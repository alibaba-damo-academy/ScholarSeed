#import "readiness.h"
#define SS_PREFLIGHT_EMBED 1
#import "preflight.m"
#import "succession.h"
#import "parking.h"
#include <node_api.h>
#include <pthread.h>
#include <stdint.h>
#if SS_DESKTOP_UPDATE_SUCCESSORS
#import "successorbridge.h"
#endif

typedef NS_ENUM(NSUInteger, SSBridgeState) {
    SSBridgeObserved,
    SSBridgeRejected,
    SSBridgeClosed,
    SSBridgeUncertain,
};

@interface SSBridgeHolder : NSObject
@property(nonatomic, strong) NSDictionary *config;
@property(nonatomic, strong) NSDictionary *selection;
@property(nonatomic, strong) NSDictionary *baseline;
@property(nonatomic, strong) NSMutableArray *pins;
@property(nonatomic, assign) napi_env environment;
@property(nonatomic, assign) pthread_t thread;
@property(nonatomic, assign) pid_t process;
@property(nonatomic, assign) uint64_t generation;
@property(nonatomic, assign) SSBridgeState state;
@property(nonatomic, assign) int uncertaintyCode;
@property(nonatomic, assign) BOOL orphan;
@property(nonatomic, assign) BOOL retirement;

@property(nonatomic, assign) BOOL planning;
@end

@implementation SSBridgeHolder
@end

static pthread_mutex_t SSBridgeMutex = PTHREAD_MUTEX_INITIALIZER;
static SSBridgeHolder *SSBridgeActive;
static uint64_t SSBridgeGeneration;
static const napi_type_tag SSBridgeTag = {UINT64_C(0x1ccbd912f4c449f1), UINT64_C(0xb28f679535ad59e3)};

static int BridgeUncertain(SSBridgeHolder *holder, int code) {
    if (!holder) return code ?: EIO;
    if (!holder.uncertaintyCode) holder.uncertaintyCode = code ?: EIO;
    holder.state = SSBridgeUncertain;
    return holder.uncertaintyCode;
}

static napi_value BridgeFallback(napi_env environment, const char *code) {
    BOOL critical = strcmp(code, "ERR_TERMINAL_RELEASE") == 0;
    bool pending = false;
    if (critical && (napi_is_exception_pending(environment, &pending) != napi_ok || pending))
        napi_fatal_error("terminal-recovery", NAPI_AUTO_LENGTH, "terminal qualification release could not be reported", NAPI_AUTO_LENGTH);
    if (napi_throw_error(environment, code, "terminal observation failed") != napi_ok && critical)
        napi_fatal_error("terminal-recovery", NAPI_AUTO_LENGTH, "terminal qualification release could not be reported", NAPI_AUTO_LENGTH);
    return NULL;
}

static napi_value BridgeFail(napi_env environment, const char *code, int system) {
    napi_value name, failure, detail;
    if (napi_create_string_utf8(environment, code, NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_error(environment, name, name, &failure) != napi_ok ||
        napi_create_int32(environment, system, &detail) != napi_ok) return BridgeFallback(environment, code);
    napi_property_descriptor property = {.utf8name = "systemCode", .value = detail, .attributes = napi_default};
    if (napi_define_properties(environment, failure, 1, &property) != napi_ok || napi_throw(environment, failure) != napi_ok)
        return BridgeFallback(environment, code);
    return NULL;
}

static BOOL BridgePath(id value) {
    return [value isKindOfClass:NSString.class] && [value hasPrefix:@"/"] &&
        [value lengthOfBytesUsingEncoding:NSUTF8StringEncoding] <= SSPreflightArgumentBytes &&
        [value rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location == NSNotFound &&
        ![[value pathComponents] containsObject:@"."] && ![[value pathComponents] containsObject:@".."];
}

static NSDictionary *BridgeArguments(napi_env environment, napi_value argument) {
    size_t length = 0, copied = 0;
    if (napi_get_value_string_utf8(environment, argument, NULL, 0, &length) != napi_ok || !length || length > SSPreflightArgumentBytes) return nil;
    char *buffer = calloc(length + 1, 1);
    if (!buffer) return nil;
    BOOL valid = napi_get_value_string_utf8(environment, argument, buffer, length + 1, &copied) == napi_ok && copied == length && strlen(buffer) == length;
    NSData *bytes = valid ? [NSData dataWithBytes:buffer length:length] : nil;
    free(buffer);
    NSDictionary *config = bytes ? [NSJSONSerialization JSONObjectWithData:bytes options:0 error:NULL] : nil;
    return [config isKindOfClass:NSDictionary.class] ? config : nil;
}

static NSDictionary *BridgeConfig(napi_env environment, napi_value argument) {
    NSDictionary *config = BridgeArguments(environment, argument);
    if (!config) return nil;
    BOOL retry = [config[@"mode"] isEqual:@"retry"];
    BOOL restored = [config[@"mode"] isEqual:@"restored"];
    BOOL abandon = [config[@"mode"] isEqual:@"abandon"];
    id missingOptIn = config[@"allowMissingCandidate"];
    BOOL planning = [config[@"mode"] isEqual:@"orphan-plan"];
    BOOL orphan = [config[@"mode"] isEqual:@"orphan"] || [config[@"mode"] isEqual:@"retire"] || planning;
    BOOL parking = [config[@"park"] isEqual:@YES] && SSObservationBoolean(config[@"park"]);
    BOOL automatic = [config[@"automatic"] isEqual:@YES] && SSObservationBoolean(config[@"automatic"]);
    NSUInteger fields = orphan ? 9 + (config[@"expected"] ? 1u : 0u) + (parking ? 1u : 0u) : (abandon || restored ? 9u : 8u);
    if (config.count != fields + (automatic ? 1u : 0u) + (missingOptIn ? 1u : 0u) ||
        (missingOptIn && (!abandon || !SSObservationBoolean(missingOptIn))) ||
        (config[@"automatic"] && (!automatic || !(restored || ([config[@"mode"] isEqual:@"orphan"] && parking)))) ||
        (planning && (parking || config[@"expected"])) || (config[@"park"] && (!parking || !orphan)) ||
        (config[@"mode"] && !orphan && !retry && !abandon && !restored) || (config[@"expected"] && (![config[@"expected"] isKindOfClass:NSDictionary.class] || !orphan)) || !SSObservationInteger(config[@"schema"]) || ![config[@"schema"] isEqual:@1] ||
        !SSBindingValid(config[@"binding"])) return nil;
    for (NSString *key in @[@"cleanup", @"preparation", @"source", @"target", @"state"]) if (!BridgePath(config[key])) return nil;
    if (abandon) return !config[@"selection"] && SSParkingPublisherExited(config) ? config : nil;
    if (retry) return config[@"selection"] ? nil : config;
    if (![config[@"selection"] isKindOfClass:NSDictionary.class]) return nil;
    id roots = config[@"selection"][@"paths"];
    if (![roots isKindOfClass:NSArray.class] || [roots count] != 3) return nil;
    for (id root in roots) if (!BridgePath(root)) return nil;
    return config;
}

static BOOL BridgeReleasePins(SSBridgeHolder *holder, NSMutableArray *pins, NSError **error) {
    while (pins.count) {
        NSValue *value = pins.lastObject;
        [pins removeLastObject];
        uint32_t failure = directory_close(value.pointerValue);
        if (failure) {
            BridgeUncertain(holder, (int)failure);
            if (pins != holder.pins) {
                [holder.pins addObjectsFromArray:pins];
                [pins removeAllObjects];
            }
            return SSObservationFail(error, (int)failure);
        }
    }
    return YES;
}

static BOOL BridgeClose(SSBridgeHolder *holder, NSError **error) {
    if (holder.state == SSBridgeUncertain) return SSObservationFail(error, holder.uncertaintyCode ?: EIO);
    if (!SSPreparationCloseChecked(error) || !SSCleanupCloseChecked(error)) {
        BridgeUncertain(holder, error && *error ? (int)(*error).code : errno);
        return NO;
    }
    if (!BridgeReleasePins(holder, holder.pins, error)) return NO;
    holder.state = SSBridgeClosed;
    if (SSBridgeActive == holder) SSBridgeActive = nil;
    return YES;
}

// A retained grant can be left intact only with a bound failure already
// published for the original installation. Older helpers consume that same
// failure acknowledgement and journal, so neither is archived or removed.
static BOOL BridgeRestoredJob(SSBridgeHolder *holder, NSDictionary *proof, NSError **error) {
    NSDictionary *config = holder.config;
    NSString *statePath = config[@"state"], *bundle = proof[@"bundleIdentifier"];
    NSURL *source = [NSURL fileURLWithPath:config[@"source"]], *target = [NSURL fileURLWithPath:config[@"target"]];
    NSURL *state = [NSURL fileURLWithPath:statePath];
    NSString *label = SSSuccessionStateLabel(bundle, statePath);
    if (!label || ![source.path.stringByDeletingLastPathComponent.stringByDeletingLastPathComponent isEqual:statePath.stringByDeletingLastPathComponent] ||
        ![proof[@"cleanup"][@"recordCount"] isEqual:@0] || [proof[@"code"] longLongValue] <= 0)
        return SSObservationFail(error, ESTALE);
    int parent = SSObservationOpenDirectory(statePath.stringByDeletingLastPathComponent);
    if (parent < 0) return SSObservationFail(error, errno);
    NSDictionary *captured = SSObservationReadAt(parent, statePath.lastPathComponent, SSSuccessionStateBytes, NO, NO, error);
    if (close(parent) != 0) return SSObservationFail(error, errno);
    if (![captured[@"snapshot"] isEqual:proof[@"state"]]) return SSObservationFail(error, ESTALE);
    NSMutableDictionary *request = [[NSJSONSerialization JSONObjectWithData:captured[@"data"] options:0 error:error] mutableCopy];
    if (![request isKindOfClass:NSMutableDictionary.class] || ![request[@"binding"] isEqual:config[@"binding"]])
        return SSObservationFail(error, ESTALE);
    for (NSString *key in @[@"updateBundleURL", @"targetBundleURL"]) {
        NSURL *url = [request[key] isKindOfClass:NSString.class] ? [NSURL URLWithString:request[key]] : nil;
        NSString *path = [key isEqual:@"updateBundleURL"] ? source.path : target.path;
        if (!url.isFileURL || url.host.length || url.query || url.fragment || ![url.path isEqual:path])
            return SSObservationFail(error, ESTALE);
        request[key] = url;
    }
    if (!SSVerifyBoundApplicationTrust(request, label, SSSuccessionRollbackKey, YES, error)) return NO;
    return SSParkRestoredJob(bundle, config, holder.baseline == nil, ^BOOL(NSError **failure) {
        NSDictionary *fresh = SSPreparationFailureSnapshot(source, target, config[@"binding"], state,
            ^SSPreparationActivity { return SSParkingActivity(config, nil, nil); }, failure);
        return [fresh isEqual:proof] && SSSuccessionRollbackAbsent(label, SSSuccessionRollbackKey, failure);
    }, error);
}

static NSDictionary *BridgeObserve(SSBridgeHolder *holder, NSError **error) {
    NSMutableArray *pins = [NSMutableArray array];
    BOOL retry = [holder.config[@"mode"] isEqual:@"retry"];
    NSDictionary *before = retry ? @{} : InspectSelection(holder.config[@"selection"], pins, error);
    NSDictionary *proof = nil;
    if ([before isEqual:holder.selection]) {
        NSURL *source = [NSURL fileURLWithPath:holder.config[@"source"]], *target = [NSURL fileURLWithPath:holder.config[@"target"]];
        NSDictionary *observed = holder.planning
            ? SSPreparationOrphanPlan(source, target, holder.config[@"binding"], [NSURL fileURLWithPath:holder.config[@"state"]], error)

            : holder.retirement
            ? SSPreparationRetirementSnapshot(source, target, holder.config[@"binding"], [NSURL fileURLWithPath:holder.config[@"state"]], holder.baseline ?: holder.config[@"expected"],
                ^SSPreparationActivity { return SSParkingActivity(holder.config, holder.baseline ?: holder.config[@"expected"], nil); }, error)
            : holder.orphan
            ? SSPreparationOrphanSnapshot(source, target, holder.config[@"binding"], [NSURL fileURLWithPath:holder.config[@"state"]], holder.baseline ?: holder.config[@"expected"],
                ^SSPreparationActivity { return SSParkingActivity(holder.config, holder.baseline ?: holder.config[@"expected"], nil); }, error)
            : (retry ? SSPreparationRetrySnapshot : SSPreparationFailureSnapshot)(source, target, holder.config[@"binding"], [NSURL fileURLWithPath:holder.config[@"state"]],
                ^SSPreparationActivity {
                    if (!retry) return InspectActivity(source, target);
                    return SSParkingActivity(holder.config, nil, ^BOOL(__unused SSProcessIdentity identity, NSString *image) {
                        // The restored Desktop can be running during retry. A
                        // ShipIt image (including aliases) is never exempted.
                        NSString *helper = SSParkingHelperPath.lastPathComponent;
                        if ([image.lastPathComponent caseInsensitiveCompare:helper] == NSOrderedSame) return NO;
                        char canonical[PATH_MAX];
                        return realpath(image.fileSystemRepresentation, canonical) &&
                            [@(canonical).lastPathComponent caseInsensitiveCompare:helper] != NSOrderedSame;
                    });
                }, error);
        int uncertainty = SSPreparationUncertaintyCode();
        if (uncertainty) {
            [holder.pins addObjectsFromArray:pins];
            [pins removeAllObjects];
            BridgeUncertain(holder, uncertainty);
            SSObservationFail(error, uncertainty);
            return nil;
        }
        if (observed && [holder.config[@"mode"] isEqual:@"restored"] &&
            (![InspectSelection(holder.config[@"selection"], pins, error) isEqual:holder.selection] ||
             !BridgeRestoredJob(holder, observed, error))) observed = nil;
        NSDictionary *after = !observed ? nil : retry ? before : InspectSelection(holder.config[@"selection"], pins, error);
        if (observed && [after isEqual:holder.selection]) {
            if (holder.orphan && [holder.config[@"park"] isEqual:@YES]) {
                NSString *label = SSSuccessionStateLabel(observed[@"bundleIdentifier"], holder.config[@"state"]);
                BOOL idle;
                if ([holder.config[@"automatic"] boolValue])
                    idle = SSParkingAutomaticSlotsIdle(observed[@"bundleIdentifier"], holder.config, error);
                else {
                    NSDictionary *job = label ? SSParkingJob(label, error) : nil;
                    idle = job && !job.count && SSParkingSystemAbsent(label, error);
                }
                if (!idle) {
                    if (!BridgeReleasePins(holder, pins, error)) return nil;
                    holder.state = SSBridgeRejected;
                    SSObservationFail(error, EBUSY);
                    return nil;
                }
            }
            NSMutableDictionary *result = [observed mutableCopy];
            result[@"selection"] = after;
            proof = result;
        }
    }
    if (!BridgeReleasePins(holder, pins, error)) return nil;
    if (!proof || (holder.baseline && ![holder.baseline isEqual:proof])) {
        holder.state = SSBridgeRejected;
        if (proof || !error || !*error) SSObservationFail(error, ESTALE);
        return nil;
    }
    return proof;
}

static SSBridgeHolder *BridgeLookup(napi_env environment, napi_callback_info info) {
    size_t arguments = 1;
    napi_value receiver;
    void *opaque = NULL;
    bool tagged = false;
    if (napi_get_cb_info(environment, info, &arguments, NULL, &receiver, NULL) != napi_ok || arguments != 0 ||
        napi_check_object_type_tag(environment, receiver, &SSBridgeTag, &tagged) != napi_ok || !tagged ||
        napi_unwrap(environment, receiver, &opaque) != napi_ok || !opaque) return nil;
    SSBridgeHolder *holder = (__bridge SSBridgeHolder *)opaque;
    if (holder.environment != environment || holder.process != getpid() || !pthread_equal(holder.thread, pthread_self())) return nil;
    return holder;
}

static const char *ObservationCode(NSError *error) {
    if ([error.domain isEqual:SSPreparationRetryDomain]) {
        if (error.code == SSPreparationOtherRequest) return "ERR_TERMINAL_OTHER_REQUEST";
        if (error.code == SSPreparationMissingPublication) return "ERR_TERMINAL_MISSING_PUBLICATION";
    }
    return "ERR_TERMINAL_OBSERVATION";
}

static napi_value BridgeObserveCall(napi_env environment, napi_callback_info info) {
    @autoreleasepool {
        pthread_mutex_lock(&SSBridgeMutex);
        @try {
            SSBridgeHolder *holder = BridgeLookup(environment, info);
            if (!holder) return BridgeFail(environment, "ERR_TERMINAL_HANDLE", EINVAL);
            if (holder.state == SSBridgeClosed) return BridgeFail(environment, "ERR_TERMINAL_CLOSED", EBADF);
            if (holder.state == SSBridgeUncertain) return BridgeFail(environment, "ERR_TERMINAL_RELEASE", holder.uncertaintyCode ?: EIO);
            if (holder.state != SSBridgeObserved || SSBridgeActive != holder || holder.generation != SSBridgeGeneration)
                return BridgeFail(environment, "ERR_TERMINAL_OBSERVATION", ESTALE);
            NSError *failure = nil;
            NSDictionary *proof = BridgeObserve(holder, &failure);
            if (!proof) return BridgeFail(environment, holder.state == SSBridgeUncertain ? "ERR_TERMINAL_RELEASE" : ObservationCode(failure),
                holder.state == SSBridgeUncertain ? holder.uncertaintyCode ?: EIO : (int)failure.code ?: EIO);
            NSData *bytes = [NSJSONSerialization dataWithJSONObject:@{@"schema":@1, @"mode":@"inspect", @"proof":proof} options:NSJSONWritingSortedKeys error:NULL];
            napi_value result;
            if (!bytes || napi_create_string_utf8(environment, bytes.bytes, bytes.length, &result) != napi_ok) {
                holder.state = SSBridgeRejected;
                return BridgeFail(environment, "ERR_TERMINAL_NATIVE", EIO);
            }
            return result;
        } @catch (__unused NSException *exception) {
            return BridgeFail(environment, "ERR_TERMINAL_RELEASE", BridgeUncertain(SSBridgeActive, EIO));
        } @finally { pthread_mutex_unlock(&SSBridgeMutex); }
    }
}

static napi_value BridgeCloseCall(napi_env environment, napi_callback_info info) {
    @autoreleasepool {
        pthread_mutex_lock(&SSBridgeMutex);
        @try {
            SSBridgeHolder *holder = BridgeLookup(environment, info);
            if (!holder) return BridgeFail(environment, "ERR_TERMINAL_HANDLE", EINVAL);
            if (holder.state != SSBridgeClosed) {
                if (SSBridgeActive != holder || holder.generation != SSBridgeGeneration) return BridgeFail(environment, "ERR_TERMINAL_HANDLE", ESTALE);
                NSError *failure = nil;
                if (!BridgeClose(holder, &failure)) return BridgeFail(environment, "ERR_TERMINAL_RELEASE", (int)failure.code ?: EIO);
            }
            napi_value result;
            if (napi_get_undefined(environment, &result) != napi_ok) return BridgeFail(environment, "ERR_TERMINAL_NATIVE", EIO);
            return result;
        } @catch (__unused NSException *exception) {
            return BridgeFail(environment, "ERR_TERMINAL_RELEASE", BridgeUncertain(SSBridgeActive, EIO));
        } @finally { pthread_mutex_unlock(&SSBridgeMutex); }
    }
}
static napi_value BridgeRepairCall(napi_env environment, napi_callback_info info) {
  @autoreleasepool {
    pthread_mutex_lock(&SSBridgeMutex);
    @try {
      SSBridgeHolder *holder = BridgeLookup(environment, info);
      if (!holder || !holder.orphan || holder.planning || holder.state != SSBridgeObserved || SSBridgeActive != holder || holder.generation != SSBridgeGeneration)
        return BridgeFail(environment, "ERR_TERMINAL_HANDLE", ESTALE);
      NSError *failure = nil;
      if (!BridgeObserve(holder, &failure)) return BridgeFail(environment, holder.state == SSBridgeUncertain ? "ERR_TERMINAL_RELEASE" : ObservationCode(failure), (int)failure.code ?: EIO);
      NSURL *source = [NSURL fileURLWithPath:holder.config[@"source"]], *target = [NSURL fileURLWithPath:holder.config[@"target"]];
      NSData *stateBytes = [[NSData alloc] initWithBase64EncodedString:holder.baseline[@"stateBytes"] options:0];
      NSMutableDictionary *request = [[NSJSONSerialization JSONObjectWithData:stateBytes options:NSJSONReadingMutableContainers error:NULL] mutableCopy];
      for (NSString *key in @[@"updateBundleURL", @"targetBundleURL"]) {
        id value = request[key];
        if (![value isKindOfClass:NSString.class]) return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
        request[key] = [NSURL URLWithString:value];
      }
      NSString *label = SSSuccessionStateLabel(request[@"bundleIdentifier"], holder.config[@"state"]);
      if (!label) return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
      BOOL repaired = holder.retirement ? SSPreparationRetirementRepair(source, target, holder.config[@"binding"], [NSURL fileURLWithPath:holder.config[@"state"]], holder.baseline,
        ^SSPreparationActivity { return SSParkingActivity(holder.config, holder.baseline, nil); },
        ^BOOL(NSError **error) { return SSVerifyRetirementTrust(request, label, error); }, &failure)
        : SSPreparationRepair(source, target, holder.config[@"binding"], [NSURL fileURLWithPath:holder.config[@"state"]], holder.baseline,
        ^SSPreparationActivity { return SSParkingActivity(holder.config, holder.baseline, nil); },
        ^BOOL(NSError **error) {
          return SSVerifySuccessionTrust(request, label, SSSuccessionRollbackKey, error) &&
            (![holder.config[@"automatic"] boolValue] || SSParkingAutomaticSlotsIdle(request[@"bundleIdentifier"], holder.config, error));
        }, &failure);
      int uncertainty = SSPreparationUncertaintyCode();
      if (uncertainty) return BridgeFail(environment, "ERR_TERMINAL_RELEASE", BridgeUncertain(holder, uncertainty));
      if (!repaired || !BridgeObserve(holder, &failure)) return BridgeFail(environment, "ERR_TERMINAL_OBSERVATION", (int)failure.code ?: EIO);
      napi_value result;
      if (napi_get_undefined(environment, &result) != napi_ok) return BridgeFail(environment, "ERR_TERMINAL_NATIVE", EIO);
      return result;
    } @catch (__unused NSException *exception) {
      return BridgeFail(environment, "ERR_TERMINAL_RELEASE", BridgeUncertain(SSBridgeActive, EIO));
    } @finally { pthread_mutex_unlock(&SSBridgeMutex); }
  }
}

static void BridgeFinalize(napi_env environment, void *data, void *hint) {
    (void)environment; (void)hint;
    CFRelease(data);
}

static napi_value BridgeOpen(napi_env environment, napi_callback_info info) {
    @autoreleasepool {
        size_t arguments = 2;
        napi_value argv[2];
        if (napi_get_cb_info(environment, info, &arguments, argv, NULL, NULL) != napi_ok || arguments != 1 || getuid() != geteuid())
            return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
        NSDictionary *config = BridgeConfig(environment, argv[0]);
        if (!config || [config[@"mode"] isEqual:@"abandon"]) return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
        pthread_mutex_lock(&SSBridgeMutex);
        @try {
            if (SSBridgeActive.state == SSBridgeUncertain) return BridgeFail(environment, "ERR_TERMINAL_RELEASE", SSBridgeActive.uncertaintyCode ?: EIO);
            if (SSBridgeActive || SSBridgeGeneration == UINT64_MAX) return BridgeFail(environment, "ERR_TERMINAL_BUSY", EBUSY);
            SSBridgeHolder *holder = [SSBridgeHolder new];
            holder.environment = environment; holder.thread = pthread_self(); holder.process = getpid();
            holder.generation = ++SSBridgeGeneration; holder.config = config; holder.pins = [NSMutableArray array];
            holder.retirement = [config[@"mode"] isEqual:@"retire"];
            holder.planning = [config[@"mode"] isEqual:@"orphan-plan"];
            holder.orphan = [config[@"mode"] isEqual:@"orphan"] || holder.retirement || holder.planning;
            SSBridgeActive = holder;
            NSError *failure = nil;
            const char *code = "ERR_TERMINAL_ARGUMENT";
            holder.selection = [config[@"mode"] isEqual:@"retry"] ? @{} : InspectSelection(config[@"selection"], holder.pins, &failure);
            BOOL ready = holder.selection != nil;
            if (ready) {
                code = "ERR_TERMINAL_OPEN";
                ready = holder.orphan
                    ? SSCleanupOpenMaintenanceDirectory(config[@"cleanup"], &failure) && SSPreparationOpenMaintenanceDirectory(config[@"preparation"], &failure)
                    : SSCleanupOpenExistingDirectory(config[@"cleanup"], &failure) && SSPreparationOpenExistingDirectory(config[@"preparation"], &failure);
            }
            if (ready) {
                if ([config[@"park"] isEqual:@YES]) {
                    code = "ERR_TERMINAL_PARK";
                    ready = SSParkSuccession(config, &failure);
                }
            }
            if (ready) {
                code = "ERR_TERMINAL_OBSERVATION";
                holder.baseline = BridgeObserve(holder, &failure);
                ready = holder.baseline != nil;
                if (!ready) code = ObservationCode(failure);
            }
            napi_value result;
            if (ready) {
                code = "ERR_TERMINAL_NATIVE";
                ready = napi_create_object(environment, &result) == napi_ok && napi_type_tag_object(environment, result, &SSBridgeTag) == napi_ok;
                if (ready) {
                    void *opaque = (void *)CFBridgingRetain(holder);
                    ready = napi_wrap(environment, result, opaque, BridgeFinalize, NULL, NULL) == napi_ok;
                    if (!ready) CFRelease(opaque);
                }
                napi_property_descriptor methods[] = {
                    {.utf8name = "observe", .method = BridgeObserveCall, .attributes = napi_default},
                    {.utf8name = "close", .method = BridgeCloseCall, .attributes = napi_default},
                    {.utf8name = "repair", .method = BridgeRepairCall, .attributes = napi_default},
                };
                if (ready) ready = napi_define_properties(environment, result, holder.orphan && !holder.planning ? 3 : 2, methods) == napi_ok;
            }
            if (ready) return result;
            int uncertainty = SSPreparationUncertaintyCode();
            if (uncertainty) BridgeUncertain(holder, uncertainty);
            if (holder.state == SSBridgeUncertain) return BridgeFail(environment, "ERR_TERMINAL_RELEASE", holder.uncertaintyCode ?: EIO);
            int system = (int)failure.code ?: EIO;
            NSError *release = nil;
            if (!BridgeClose(holder, &release)) return BridgeFail(environment, "ERR_TERMINAL_RELEASE", (int)release.code ?: EIO);
            return BridgeFail(environment, code, system);
        } @catch (__unused NSException *exception) {
            return BridgeFail(environment, "ERR_TERMINAL_RELEASE", BridgeUncertain(SSBridgeActive, EIO));
        } @finally { pthread_mutex_unlock(&SSBridgeMutex); }
    }
}

#ifndef SS_TERMINAL_MAINTENANCE
static napi_value BridgeRootFailureReceipt(napi_env env, napi_callback_info info) {
    size_t count = 2;
    napi_value arguments[2], result;
    double fd;
    struct stat held;
    BOOL safe = napi_get_cb_info(env, info, &count, arguments, NULL, NULL) == napi_ok && count == 1 &&
        napi_get_value_double(env, arguments[0], &fd) == napi_ok && fd >= 0 && fd <= INT_MAX && fd == (int)fd &&
        fstat((int)fd, &held) == 0 && S_ISREG(held.st_mode) && held.st_uid == 0 && held.st_nlink == 1 &&
        (held.st_mode & ALLPERMS) == 0644 && SSReadinessFileHasNoACL((int)fd);
    return napi_get_boolean(env, safe, &result) == napi_ok ? result : BridgeFallback(env, "ERR_TERMINAL_NATIVE");
}
#if SS_DESKTOP_UPDATE_SUCCESSORS
static napi_value BridgeSupportsInstallAdmission(napi_env env, napi_callback_info info) {
    (void)info;
    Class primary = NSClassFromString(@"SQRLUpdater");
    Class successor = NSClassFromString(@"SSSuccessorUpdater");
    BOOL available = [primary respondsToSelector:@selector(ss_commitPrimary:admit:error:)] &&
        [successor instancesRespondToSelector:@selector(ss_commitSuccessor:admit:error:)];
    napi_value result;
    return napi_get_boolean(env, available, &result) == napi_ok ? result : BridgeFallback(env, "ERR_TERMINAL_NATIVE");
}

static napi_value BridgeCommitGrant(napi_env env, napi_callback_info info, BOOL primary) {
    @autoreleasepool {
        size_t count = 4, expected = primary ? 2 : 3;
        napi_value args[4], receiver;
        napi_valuetype type;
        if (!NSThread.isMainThread || napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != expected ||
            napi_typeof(env, args[count - 1], &type) != napi_ok || type != napi_function ||
            napi_get_undefined(env, &receiver) != napi_ok) return SSSuccessorError(env, "Invalid installation admission");
        NSDictionary *binding = BridgeArguments(env, args[count - 2]);
        if (!SSBindingValid(binding)) return SSSuccessorError(env, "Invalid installation binding");
        napi_value callback = args[count - 1];
        __block napi_status status = napi_ok;
        __block BOOL admissionStarted = NO;
        BOOL (^admit)(void) = ^BOOL{
            if (!NSThread.isMainThread) return NO;
            admissionStarted = YES;
            status = napi_call_function(env, receiver, callback, 0, NULL, NULL);
            return status == napi_ok;
        };
        NSError *error = nil;
        BOOL committed;
        SSSuccessorHandle *handle = nil;
        @try {
          if (primary) {
            Class<SSSuccessorFactory> factory = (Class<SSSuccessorFactory>)NSClassFromString(@"SQRLUpdater");
            if (![factory respondsToSelector:@selector(ss_commitPrimary:admit:error:)])
                return SSSuccessorError(env, "Primary installation admission unavailable");
            committed = [factory ss_commitPrimary:binding admit:admit error:&error];
          } else {
            handle = SSFindSuccessor(env, args[0]);
            if (!handle.ready || ![handle.updater respondsToSelector:@selector(ss_commitSuccessor:admit:error:)])
                return SSSuccessorError(env, "Successor installation admission unavailable");
            committed = [handle.updater ss_commitSuccessor:binding admit:admit error:&error];
            if (committed) handle.ready = NO;
          }
        } @catch (NSException *exception) {
            // Publication may already have occurred after admission.
            if (admissionStarted) handle.ready = NO;
            if (status == napi_pending_exception) return NULL;
            return SSSuccessorError(env, exception.reason.UTF8String ?: "Native installation grant raised an exception");
        }
        if (status == napi_pending_exception) return NULL;
        // Before admission, Desktop still owns the original downloaded request.
        if (!committed && !admissionStarted &&
            (([error.domain isEqual:NSPOSIXErrorDomain] && error.code == ENOSPC) ||
             ([error.domain isEqual:NSCocoaErrorDomain] && error.code == NSFileWriteOutOfSpaceError))) {
            napi_throw_error(env, "ENOSPC", error.localizedDescription.UTF8String);
            return NULL;
        }
        if (!committed && !admissionStarted && [error.domain isEqual:NSPOSIXErrorDomain]) {
            // A bound refusal uses the preparation domain. ESTALE also reports changed identity.
            switch (error.code) {
                case EINTR:
                case EAGAIN:
                case EBUSY:
                case EIO:
                case EMFILE:
                case ENFILE:
                case ETIMEDOUT:
                    return BridgeFail(env, "ERR_UPDATE_GRANT_UNAVAILABLE", (int)error.code);
            }
        }
        if (!committed) return SSSuccessorError(env, error.localizedDescription.UTF8String ?: "Installation grant did not commit");
        return receiver;
    }
}
static napi_value BridgeCommitPrimary(napi_env env, napi_callback_info info) {
    return BridgeCommitGrant(env, info, YES);
}
static napi_value BridgeCommitSuccessor(napi_env env, napi_callback_info info) {
    return BridgeCommitGrant(env, info, NO);
}
#endif
static napi_value BridgePrivilegedPreparation(napi_env environment, napi_callback_info info) {
    @autoreleasepool {
        size_t count = 1;
        napi_value argument, result;
        if (napi_get_cb_info(environment, info, &count, &argument, NULL, NULL) != napi_ok || count != 1)
            return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
        SSPreparationProof proof = SSPreparationPrivilegedProof(BridgeArguments(environment, argument));
        // Legacy bridges returned false for transport failure. Only this tagged
        // reply identifies a live helper's bound denial.
        napi_status status = proof == SSPreparationProofInvalid ?
            napi_create_string_utf8(environment, "invalid", NAPI_AUTO_LENGTH, &result) :
            napi_get_boolean(environment, proof == SSPreparationProofReady, &result);
        return status == napi_ok ? result : BridgeFallback(environment, "ERR_TERMINAL_NATIVE");
    }
}
static napi_value BridgePreparationJobAbsent(napi_env environment, napi_callback_info info) {
    @autoreleasepool {
        size_t count = 1;
        napi_value argument, result;
        if (napi_get_cb_info(environment, info, &count, &argument, NULL, NULL) != napi_ok || count != 1)
            return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
        NSDictionary *config = BridgeArguments(environment, argument);
        NSString *state = config[@"state"];
        NSString *label = BridgePath(state) ? SSSuccessionStateLabel(config[@"bundle"], state) : nil;
        NSDictionary *job = label ? SSParkingJob(label, NULL) : nil;
        BOOL absent = job && !job.count && SSParkingSystemAbsent(label, NULL) &&
            SSSuccessionRollbackAbsent(label, SSSuccessionRollbackKey, NULL);
        return napi_get_boolean(environment, absent, &result) == napi_ok
            ? result : BridgeFallback(environment, "ERR_TERMINAL_NATIVE");
    }
}
static napi_value BridgeObservedLaunch(napi_env environment, napi_callback_info info) {
    @autoreleasepool {
        size_t count = 1;
        napi_value argument, result;
        if (napi_get_cb_info(environment, info, &count, &argument, NULL, NULL) != napi_ok || count != 1)
            return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
        NSDictionary *config = BridgeArguments(environment, argument);
        if (config.count != 3 || !BridgePath(config[@"cleanup"]) ||
            !BridgePath(config[@"source"]) || !BridgePath(config[@"target"]))
            return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
        pthread_mutex_lock(&SSBridgeMutex);
        @try {
            if (SSBridgeActive) return BridgeFail(environment, "ERR_TERMINAL_OPEN", EBUSY);
            BOOL observed = SSCleanupOpenExistingDirectory(config[@"cleanup"], NULL) &&
                SSCleanupObservedLaunch([NSURL fileURLWithPath:config[@"source"]],
                                        [NSURL fileURLWithPath:config[@"target"]], NULL);
            if (!SSCleanupCloseChecked(NULL)) return BridgeFail(environment, "ERR_TERMINAL_RELEASE", EIO);
            if (napi_get_boolean(environment, observed, &result) != napi_ok)
                return BridgeFail(environment, "ERR_TERMINAL_NATIVE", EIO);
            return result;
        } @finally {
            pthread_mutex_unlock(&SSBridgeMutex);
        }
    }
}

static napi_value BridgeAbandonPreparation(napi_env environment, napi_callback_info info) {
    @autoreleasepool {
        size_t count = 1;
        napi_value argument, result;
        if (napi_get_cb_info(environment, info, &count, &argument, NULL, NULL) != napi_ok ||
            count != 1 || getuid() == 0 || getuid() != geteuid())
            return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
        NSDictionary *config = BridgeConfig(environment, argument);
        // Match the POSIX paths captured by Desktop and the kernel process reader.
        char appPath[PATH_MAX], executablePath[PATH_MAX];
        NSBundle *bundle = NSBundle.mainBundle;
        if (!bundle.bundleURL.isFileURL || !bundle.executableURL.isFileURL ||
            !realpath(bundle.bundleURL.fileSystemRepresentation, appPath) ||
            !realpath(bundle.executableURL.fileSystemRepresentation, executablePath))
            return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
        NSString *application = @(appPath);
        if (![config[@"mode"] isEqual:@"abandon"] || ![config[@"target"] isEqual:application] ||
            ![[config[@"source"] stringByDeletingLastPathComponent].stringByDeletingLastPathComponent
                isEqual:[config[@"state"] stringByDeletingLastPathComponent]])
            return BridgeFail(environment, "ERR_TERMINAL_ARGUMENT", EINVAL);
        pthread_mutex_lock(&SSBridgeMutex);
        @try {
            if (SSBridgeActive) return BridgeFail(environment, "ERR_TERMINAL_OPEN", EBUSY);
            if (!SSPreparationCloseChecked(NULL) || !SSCleanupCloseChecked(NULL))
                return BridgeFail(environment, "ERR_TERMINAL_RELEASE", EIO);
            // An unauthorized helper may hold both locks while waiting for
            // application exit. Verify the prepared journal before fencing
            // its exact job, then recheck it after acquiring both locks.
            NSDictionary *request = nil;
            NSDictionary *prepared = nil;
            NSError *failure = nil;
            BOOL abandoned = SSParkRequestJob(config, NSBundle.mainBundle.bundleIdentifier, &request, &prepared, &failure) &&
                SSCleanupOpenMaintenanceDirectory(config[@"cleanup"], &failure) &&
                SSPreparationOpenMaintenanceDirectory(config[@"preparation"], &failure);
            if (abandoned) {
                NSURL *state = [NSURL fileURLWithPath:config[@"state"]];
                NSString *label = SSSuccessionStateLabel(request[@"bundleIdentifier"], state.path);
                NSURL *source = request[@"updateBundleURL"], *target = request[@"targetBundleURL"];
                SSProcessExemption desktop = SSParkingDesktopExemption(application, @(executablePath),
                    ObserveIdentity, ObserveExecutable);
                abandoned = label && SSPreparationAbandon(source, target, config[@"binding"],
                    prepared,
                    ^SSPreparationActivity { return SSParkingActivity(config, nil, desktop); },
                    ^NSDictionary *(NSError **error) {
                        return SSParkingAbandonSnapshot(config, request, state, label, YES, error);
                    }, &failure);
            }
            if (!SSPreparationCloseChecked(NULL) || !SSCleanupCloseChecked(NULL))
                return BridgeFail(environment, "ERR_TERMINAL_RELEASE", EIO);
            if (!abandoned)
                return BridgeFail(environment, "ERR_TERMINAL_ABANDON", (int)failure.code ?: EIO);
            if (napi_get_boolean(environment, true, &result) != napi_ok)
                return BridgeFail(environment, "ERR_TERMINAL_NATIVE", EIO);
            return result;
        } @catch (__unused NSException *exception) {
            SSPreparationCloseChecked(NULL);
            SSCleanupCloseChecked(NULL);
            return BridgeFail(environment, "ERR_TERMINAL_RELEASE", EIO);
        } @finally {
            pthread_mutex_unlock(&SSBridgeMutex);
        }
    }
}
#endif

static napi_value BridgeInitialize(napi_env environment, napi_value exports) {
    napi_property_descriptor methods[] = {
        {.utf8name = "open", .method = BridgeOpen, .attributes = napi_default},
#ifndef SS_TERMINAL_MAINTENANCE
        {.utf8name = "observedLaunch", .method = BridgeObservedLaunch, .attributes = napi_default},
        {.utf8name = "rootFailureReceipt", .method = BridgeRootFailureReceipt, .attributes = napi_default},
        {.utf8name = "privilegedPreparation", .method = BridgePrivilegedPreparation, .attributes = napi_default},
        {.utf8name = "preparationJobAbsent", .method = BridgePreparationJobAbsent, .attributes = napi_default},
        {.utf8name = "abandonPreparation", .method = BridgeAbandonPreparation, .attributes = napi_default},
#if SS_DESKTOP_UPDATE_SUCCESSORS
        {.utf8name = "supportsInstallAdmission", .method = BridgeSupportsInstallAdmission, .attributes = napi_default},
        {.utf8name = "commitPrimary", .method = BridgeCommitPrimary, .attributes = napi_default},
        {.utf8name = "commitSuccessor", .method = BridgeCommitSuccessor, .attributes = napi_default},
        {.utf8name = "prepareSuccessor", .method = SSPrepareSuccessor, .attributes = napi_default},
        {.utf8name = "prepareInteractiveSuccessor", .method = SSPrepareInteractiveSuccessor, .attributes = napi_default},
        {.utf8name = "installSuccessor", .method = SSInstallSuccessor, .attributes = napi_default},
        {.utf8name = "disposeSuccessor", .method = SSDisposeSuccessor, .attributes = napi_default},
#endif
#endif
    };
    if (napi_define_properties(environment, exports, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok) return BridgeFail(environment, "ERR_TERMINAL_NATIVE", EIO);
    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, BridgeInitialize)
