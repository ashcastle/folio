#import "panel_export.h"
#include <errno.h>
#include <sys/stat.h>
#include <unistd.h>

@implementation FolioExport {
    NSURL *_destination;
    NSURL *_directory;
    NSURL *_temporary;
    NSFileHandle *_file;
    unsigned long long _remaining;
    BOOL _replacing;
    struct stat _before;
}

+ (BOOL)validSize:(NSNumber *)size {
    return [size isKindOfClass:NSNumber.class] && size.unsignedLongLongValue<=512ULL*1024*1024 &&
        size.doubleValue==(double)size.unsignedLongLongValue;
}

- (instancetype)initWithDestination:(NSURL *)destination size:(NSNumber *)size {
    self=[super init];
    if (!self || !destination.isFileURL || ![FolioExport validSize:size]) return nil;
    _destination=destination;
    _remaining=size.unsignedLongLongValue;
    _replacing=lstat(destination.fileSystemRepresentation,&_before)==0;
    if (_replacing ? !S_ISREG(_before.st_mode) : errno!=ENOENT) return nil;

    // NSItemReplacementDirectory is private and on the destination volume.
    // An interrupted transfer never truncates the selected file.
    NSFileManager *manager=NSFileManager.defaultManager;
    _directory=[manager URLForDirectory:NSItemReplacementDirectory inDomain:NSUserDomainMask
        appropriateForURL:destination create:YES error:nil];
    if (!_directory) return nil;
    NSURL *file=[_directory URLByAppendingPathComponent:destination.lastPathComponent];
    if (![NSData.data writeToURL:file options:NSDataWritingWithoutOverwriting error:nil]) return nil;
    _temporary=file;
    _file=[NSFileHandle fileHandleForWritingToURL:_temporary error:nil];
    return _file ? self : nil;
}

- (BOOL)appendBase64:(NSString *)encoded {
    if (!_file) return NO;
    NSData *chunk=nil;
    if ([encoded isKindOfClass:NSString.class] && encoded.length<=1024*1024)
        chunk=[[NSData alloc] initWithBase64EncodedString:encoded options:0];
    if (!chunk.length || chunk.length>_remaining || ![_file writeData:chunk error:nil]) {
        [self cancel];
        return NO;
    }
    _remaining-=chunk.length;
    return YES;
}

- (BOOL)publish {
    if (_remaining || !_file || ![_file synchronizeAndReturnError:nil] || ![_file closeAndReturnError:nil])
        return NO;
    _file=nil;
    NSFileManager *manager=NSFileManager.defaultManager;
    if (!_replacing)
        return [manager moveItemAtURL:_temporary toURL:_destination error:nil];
    // Only replace the regular file the user agreed to overwrite. Reject
    // common concurrent edits and path substitutions during the transfer.
    struct stat current;
    if (lstat(_destination.fileSystemRepresentation,&current) || !S_ISREG(current.st_mode) ||
        current.st_dev!=_before.st_dev || current.st_ino!=_before.st_ino ||
        current.st_size!=_before.st_size || current.st_mtimespec.tv_sec!=_before.st_mtimespec.tv_sec ||
        current.st_mtimespec.tv_nsec!=_before.st_mtimespec.tv_nsec) return NO;
    return [manager replaceItemAtURL:_destination withItemAtURL:_temporary backupItemName:nil
        options:0 resultingItemURL:nil error:nil];
}

- (BOOL)finish {
    BOOL ok=[self publish];
    [self cancel];
    return ok;
}

- (void)cancel {
    [_file closeAndReturnError:nil];
    _file=nil;
    if (_temporary) unlink(_temporary.fileSystemRepresentation);
    if (_directory) rmdir(_directory.fileSystemRepresentation);
    _temporary=nil;
    _directory=nil;
}

- (void)dealloc {
    [self cancel];
}
@end
