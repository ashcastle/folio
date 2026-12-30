#import <Foundation/Foundation.h>

// A save panel grants a single destination. All filesystem work runs off
// the window thread, one chunk at a time. Dropping the writer cancels it.
@interface FolioExport : NSObject
+ (BOOL)validSize:(NSNumber *)size;
- (instancetype)initWithDestination:(NSURL *)destination size:(NSNumber *)size;
- (BOOL)appendBase64:(NSString *)encoded;
- (BOOL)finish;
- (void)cancel;
@end
