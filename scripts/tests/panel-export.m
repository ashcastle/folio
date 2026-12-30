// Exercise the native writer in a scratch directory without opening a save panel.
#import "panel_export.h"
#include <assert.h>
#include <unistd.h>

static FolioExport *begin(NSURL *url, NSUInteger size) {
    FolioExport *writer=[[FolioExport alloc] initWithDestination:url size:@(size)];
    assert(writer);
    return writer;
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        assert(argc==2);
        NSURL *dir=[NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[1]] isDirectory:YES];
        NSURL *url=[dir URLByAppendingPathComponent:@"도면.sc"];
        const NSUInteger limit=512*1024*1024;
        assert([FolioExport validSize:@(limit)]);
        assert(![FolioExport validSize:@(limit+1)]);
        assert(![FolioExport validSize:@(-1)]);
        assert(![FolioExport validSize:@(0.5)]);
        assert(![[FolioExport alloc] initWithDestination:dir size:@1]);
        assert([begin(url,0) finish]);
        assert([NSData dataWithContentsOfURL:url].length==0);

        NSData *original=[@"원본" dataUsingEncoding:NSUTF8StringEncoding];
        assert([original writeToURL:url atomically:YES]);
        for (NSString *bad in @[@"", @"??", @"AAAA"]) {
            FolioExport *writer=begin(url,2);
            assert(![writer appendBase64:bad]);
            assert(![writer finish]);
            assert([[NSData dataWithContentsOfURL:url] isEqual:original]);
        }
        FolioExport *early=begin(url,4);
        assert([early appendBase64:@"AAH+"]);
        assert(![early finish]);
        FolioExport *cancelled=begin(url,3);
        assert([cancelled appendBase64:@"AAH+"]);
        [cancelled cancel];
        assert(![cancelled finish]);
        assert([[NSData dataWithContentsOfURL:url] isEqual:original]);

        NSMutableData *block=[NSMutableData dataWithLength:768*1024];
        for (NSUInteger i=0;i<block.length;i++) ((unsigned char *)block.mutableBytes)[i]=i%251;
        NSString *encoded=[block base64EncodedStringWithOptions:0];
        FolioExport *complete=begin(url,block.length+1);
        assert([complete appendBase64:encoded]);
        assert([complete appendBase64:@"/w=="]);
        assert([[NSData dataWithContentsOfURL:url] isEqual:original]);
        assert([complete finish]);
        assert(![complete finish]);
        [block appendBytes:"\xff" length:1];
        assert([[NSData dataWithContentsOfURL:url] isEqual:block]);

        // A file edited or created while the user is exporting must survive.
        for (NSString *name in @[@"도면.sc",@"새 도면.sc"]) {
            NSURL *other=[dir URLByAppendingPathComponent:name];
            FolioExport *waiting=begin(other,3);
            assert([waiting appendBase64:@"AAH+"]);
            assert([original writeToURL:other atomically:YES]);
            assert(![waiting finish]);
            assert([[NSData dataWithContentsOfURL:other] isEqual:original]);
        }
        NSURL *link=[dir URLByAppendingPathComponent:@"링크.sc"];
        assert(symlink(url.fileSystemRepresentation,link.fileSystemRepresentation)==0);
        assert(![[FolioExport alloc] initWithDestination:link size:@0]);
    }
    return 0;
}
