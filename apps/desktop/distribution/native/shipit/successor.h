#import <Foundation/Foundation.h>

static NSString * const SSUpdateInteractionHeader = @"X-ScholarSeed-Update-Interaction";
static NSString * const SSUpdateInteractionAllowed = @"1";

// Registered by the Squirrel instance that prepared the primary request.
void SSRememberPrimaryUpdater(id updater);

// Private Desktop ABI implemented by the packaged Squirrel framework.
@protocol SSSuccessor <NSObject>
- (BOOL)ss_installSuccessor:(NSError **)error;
- (void)ss_disposeSuccessor;
@optional
- (BOOL)ss_commitSuccessor:(NSDictionary *)binding admit:(BOOL (^)(void))admit error:(NSError **)error;
@end

@protocol SSSuccessorFactory <NSObject>
+ (id<SSSuccessor>)ss_prepareSuccessor:(NSURL *)feed alternate:(BOOL)alternate
                            completion:(void (^)(NSError *error))completion;
@optional
+ (BOOL)ss_commitPrimary:(NSDictionary *)binding admit:(BOOL (^)(void))admit error:(NSError **)error;
+ (id<SSSuccessor>)ss_prepareInteractiveSuccessor:(NSURL *)feed alternate:(BOOL)alternate
                                       completion:(void (^)(NSError *error))completion;
@end
