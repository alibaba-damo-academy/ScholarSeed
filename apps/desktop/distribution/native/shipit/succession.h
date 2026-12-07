#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import "binding.h"
#import "observation.h"
#include <errno.h>

static const NSUInteger SSSuccessionStateBytes = 64 * 1024;
static const NSUInteger SSSuccessionRequestFields = 7;
static const NSUInteger SSSuccessionStateArgument = 2;
static NSString * const SSSuccessionHelperSuffix = @".ShipIt";
static NSString * const SSSuccessionAlternateSuffix = @".ShipIt.next";
static NSString * const SSSuccessionTeamPattern = @"^[A-Z0-9]{10}$";
static NSString * const SSSuccessionBundlePattern = @"^[A-Za-z0-9.-]+$";
static NSString * const SSSuccessionRollbackKey = @"SQRLInstallerOwnedBundle";

static inline BOOL SSSuccessionLabelMatches(id bundle, id label) {
  if (![bundle isKindOfClass:NSString.class] || [bundle rangeOfString:SSSuccessionBundlePattern options:NSRegularExpressionSearch].location != 0)
    return NO;
  return [label isEqual:[bundle stringByAppendingString:SSSuccessionHelperSuffix]] ||
    [label isEqual:[bundle stringByAppendingString:SSSuccessionAlternateSuffix]];
}

static inline NSString *SSSuccessionStateLabel(id bundle, NSString *path) {
  NSString *label = path.stringByDeletingLastPathComponent.lastPathComponent;
  return [path.lastPathComponent isEqual:@"ShipItState.plist"] && SSSuccessionLabelMatches(bundle, label) ? label : nil;
}

static inline NSURL *SSSuccessionStateURL(void) {
  NSArray *arguments = NSProcessInfo.processInfo.arguments;
  return arguments.count > SSSuccessionStateArgument ? [NSURL fileURLWithPath:arguments[SSSuccessionStateArgument]] : nil;
}
static inline BOOL SSSuccessionRollbackAbsent(NSString *label, NSString *rollbackKey, NSError **error) {
  if (![label isKindOfClass:NSString.class] || !label.length ||
      ![rollbackKey isKindOfClass:NSString.class] || !rollbackKey.length) return SSObservationFail(error, EINVAL);
  CFPropertyListRef rollback = CFPreferencesCopyValue((__bridge CFStringRef)rollbackKey, (__bridge CFStringRef)label, kCFPreferencesCurrentUser, kCFPreferencesCurrentHost);
  if (!rollback) return YES;
  CFRelease(rollback);
  return SSObservationFail(error, EBUSY);
}
static inline NSDictionary *SSSuccessionRequest(NSDictionary *request) {
  NSMutableDictionary *serialized = [request mutableCopy];
  for (NSString *key in @[@"updateBundleURL", @"targetBundleURL"]) {
    NSURL *application = request[key];
    if (![application isKindOfClass:NSURL.class] || !application.isFileURL || application.host.length) return nil;
    serialized[key] = application.absoluteString;
  }
  return serialized;
}
static inline BOOL SSSuccessionSigned(NSURL *application, SecRequirementRef requirement, NSError **error) {
  SecStaticCodeRef code = NULL;
  OSStatus status = SecStaticCodeCreateWithPath((__bridge CFURLRef)application, kSecCSDefaultFlags, &code);
  if (status == errSecSuccess) status = SecStaticCodeCheckValidity(code,
    kSecCSCheckAllArchitectures | kSecCSStrictValidate | kSecCSCheckNestedCode | kSecCSNoNetworkAccess, requirement);
  if (code) CFRelease(code);
  if (status == errSecSuccess) return YES;
  if (error) *error = [NSError errorWithDomain:NSOSStatusErrorDomain code:status userInfo:nil];
  return NO;
}
static inline BOOL SSVerifyBoundApplicationTrust(NSDictionary *request, NSString *label, NSString *rollbackKey,
    BOOL authorized, NSError **error) {
  NSString *bundle = request[@"bundleIdentifier"];
  NSDictionary *serialized = SSSuccessionRequest(request);
  if (request.count != SSSuccessionRequestFields || !SSBindingValid(request[@"binding"]) ||
      ![bundle isKindOfClass:NSString.class] || [bundle rangeOfString:SSSuccessionBundlePattern options:NSRegularExpressionSearch].location != 0 ||
      !SSSuccessionLabelMatches(bundle, label) ||
      !SSObservationBoolean(request[@"installationAuthorized"]) || [request[@"installationAuthorized"] boolValue] != authorized ||
      !SSObservationBoolean(request[@"launchAfterInstallation"]) || [request[@"launchAfterInstallation"] boolValue] != authorized ||
      !SSObservationBoolean(request[@"useUpdateBundleName"]) || !serialized)
    return SSObservationFail(error, EINVAL);
  if (!SSSuccessionRollbackAbsent(label, rollbackKey, error)) return NO;
  SecCodeRef running = NULL;
  CFDictionaryRef information = NULL;
  OSStatus status = SecCodeCopySelf(kSecCSDefaultFlags, &running);
  if (status == errSecSuccess) status = SecCodeCopySigningInformation(running, kSecCSSigningInformation, &information);
  NSString *team = information ? ((__bridge NSDictionary *)information)[(__bridge NSString *)kSecCodeInfoTeamIdentifier] : nil;
  if (running) CFRelease(running);
  SecRequirementRef requirement = NULL;
  if (status == errSecSuccess && [team isKindOfClass:NSString.class] &&
      [team rangeOfString:SSSuccessionTeamPattern options:NSRegularExpressionSearch].location == 0) {
    NSString *text = [NSString stringWithFormat:@"anchor apple generic and certificate leaf[subject.OU] = \"%@\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier \"%@\"", team, bundle];
    status = SecRequirementCreateWithString((__bridge CFStringRef)text, kSecCSDefaultFlags, &requirement);
  } else status = errSecCSUnsigned;
  if (information) CFRelease(information);
  BOOL verified = status == errSecSuccess;
  for (NSString *key in @[@"updateBundleURL", @"targetBundleURL"]) {
    if (!verified) break;
    verified = SSSuccessionSigned(request[key], requirement, error);
  }
  if (requirement) CFRelease(requirement);
  return verified ? YES : SSObservationFail(error, EPERM);
}
static inline BOOL SSVerifySuccessionTrust(NSDictionary *request, NSString *label, NSString *rollbackKey, NSError **error) {
  return SSVerifyBoundApplicationTrust(request, label, rollbackKey, NO, error);
}
static inline BOOL SSVerifySuccession(NSDictionary *request, NSURL *state, NSString *label, NSString *rollbackKey, NSError **error) {
  if (!state.isFileURL || state.host.length || ![label isEqual:SSSuccessionStateLabel(request[@"bundleIdentifier"], state.path)])
    return SSObservationFail(error, EINVAL);
  int directory = SSObservationOpenDirectory(state.path.stringByDeletingLastPathComponent);
  if (directory < 0) return SSObservationFail(error, errno);
  NSDictionary *before = SSObservationReadAt(directory, state.lastPathComponent, SSSuccessionStateBytes, NO, NO, error);
  NSDictionary *current = before ? [NSJSONSerialization JSONObjectWithData:before[@"data"] options:0 error:NULL] : nil;
  BOOL verified = [current isEqual:SSSuccessionRequest(request)] && SSVerifySuccessionTrust(request, label, rollbackKey, error);
  NSDictionary *after = verified ? SSObservationReadAt(directory, state.lastPathComponent, SSSuccessionStateBytes, NO, NO, error) : nil;
  if (close(directory) != 0) return SSObservationFail(error, errno);
  if (!verified || ![before[@"snapshot"] isEqual:after[@"snapshot"]]) return SSObservationFail(error, EPERM);
  return YES;
}
static inline BOOL SSVerifyRetirementTrust(NSDictionary *request, NSString *label, NSError **error) {
  NSString *bundle = request[@"bundleIdentifier"];
  if (![bundle isKindOfClass:NSString.class] || [bundle rangeOfString:SSSuccessionBundlePattern options:NSRegularExpressionSearch].location != 0 ||
      !SSSuccessionLabelMatches(bundle, label)) return SSObservationFail(error, EINVAL);
  if (!SSSuccessionRollbackAbsent(label, SSSuccessionRollbackKey, error)) return NO;
  SecCodeRef running = NULL; CFDictionaryRef information = NULL; SecRequirementRef requirement = NULL;
  OSStatus status = SecCodeCopySelf(kSecCSDefaultFlags, &running);
  if (status == errSecSuccess) status = SecCodeCopySigningInformation(running, kSecCSSigningInformation, &information);
  NSString *team = information ? ((__bridge NSDictionary *)information)[(__bridge NSString *)kSecCodeInfoTeamIdentifier] : nil;
  if (running) CFRelease(running);
  if (status == errSecSuccess && [team isKindOfClass:NSString.class] &&
      [team rangeOfString:SSSuccessionTeamPattern options:NSRegularExpressionSearch].location == 0) {
    NSString *text = [NSString stringWithFormat:@"anchor apple generic and certificate leaf[subject.OU] = \"%@\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and identifier \"%@\"", team, bundle];
    status = SecRequirementCreateWithString((__bridge CFStringRef)text, kSecCSDefaultFlags, &requirement);
  } else status = errSecCSUnsigned;
  if (information) CFRelease(information);
  BOOL valid = status == errSecSuccess && SSSuccessionSigned(request[@"targetBundleURL"], requirement, error);
  if (requirement) CFRelease(requirement);
  return valid ? YES : SSObservationFail(error, EPERM);
}
