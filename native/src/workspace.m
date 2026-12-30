// GPUI owns this NSView. A private scheme serves only the bundled editor assets,
// validated engine bytes, and one-use handles for explicitly selected files.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import "panel_export.h"

extern void *folio_module(const char *name, size_t *len);
extern size_t folio_read_module(void *module, void *dest, size_t len);
extern void folio_release_module(void *module);

static BOOL local(NSURL *url) {
    return [url.scheme isEqual:@"folio"] && [url.host isEqual:@"localhost"] &&
        !url.user && !url.password && !url.port;
}
static NSString *mime(NSString *file) {
    return @{@"js":@"text/javascript", @"mjs":@"text/javascript", @"css":@"text/css",
             @"html":@"text/html", @"txt":@"text/plain", @"json":@"application/json",
             @"ttf":@"font/ttf", @"woff":@"font/woff", @"woff2":@"font/woff2",
             @"svg":@"image/svg+xml", @"png":@"image/png", @"wasm":@"application/wasm",
             @"jpg":@"image/jpeg", @"webp":@"image/webp", @"gif":@"image/gif",
             @"pdf":@"application/pdf"}[file.pathExtension.lowercaseString] ?: @"application/octet-stream";
}

@interface FolioHost : NSObject<WKURLSchemeHandler,WKScriptMessageHandlerWithReply,WKNavigationDelegate,WKUIDelegate>
@property(nonatomic,copy) NSString *root;
@property(nonatomic,weak) WKWebView *view;
@property(nonatomic,strong) NSMutableSet *tasks;
@property(nonatomic,strong) NSMutableDictionary *grants;
@property(nonatomic,strong) NSMutableArray *pending;
@property(nonatomic,strong) FolioExport *transfer;
@property(nonatomic) BOOL saving;
@property(nonatomic) BOOL ready;
@property(nonatomic) int event;
#ifdef FOLIO_VISUAL_TESTS
@property(nonatomic) BOOL succeeded;
#endif
@end

@implementation FolioHost
- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
  decisionHandler:(void (^)(WKNavigationActionPolicy))resolve {
    NSURL *url=action.request.URL;
    BOOL main=action.targetFrame.isMainFrame;
    BOOL allowed=local(url) && (!main || [url.path isEqual:@"/index.html"]) &&
        (!main || !self.ready);
    if (!main && [url.absoluteString isEqual:@"about:blank"]) allowed=YES;
    resolve(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)fail:(id<WKURLSchemeTask>)task reason:(NSInteger)code {
    [self.tasks removeObject:task];
    [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:code userInfo:nil]];
}
- (void)headers:(id<WKURLSchemeTask>)task type:(NSString *)type length:(NSUInteger)length {
    NSMutableDictionary *headers=[@{@"Content-Type":type,@"Content-Length":@(length).stringValue,
        @"X-Content-Type-Options":@"nosniff", @"Cache-Control":@"no-store"} mutableCopy];
    if ([type isEqual:@"text/html"]) {
        headers[@"Content-Type"]=@"text/html; charset=utf-8";
        headers[@"Content-Security-Policy"]=@"default-src 'self' folio:; script-src 'self' folio: 'wasm-unsafe-eval'; style-src 'self' folio: 'unsafe-inline'; connect-src 'self' folio:; img-src 'self' folio: blob: data:; media-src 'self' folio: blob: data:; font-src 'self' folio: data:; object-src 'none'; base-uri 'none'; frame-src 'self' folio:; worker-src 'self' folio: blob:; form-action 'none'";
    }
    [task didReceiveResponse:[[NSHTTPURLResponse alloc] initWithURL:task.request.URL statusCode:200 HTTPVersion:@"HTTP/1.1" headerFields:headers]];
}
// Always entered on the module worker. A synchronous handoff prevents the
// main queue from accumulating a whole module and lets cancellation stop I/O.
- (void)loadModule:(NSString *)key task:(id<WKURLSchemeTask>)task {
    size_t length=0;
    void *module=folio_module(key.UTF8String,&length);
    __block BOOL active=NO;
    dispatch_sync(dispatch_get_main_queue(), ^{
        if (![self.tasks containsObject:task]) return;
        if (!module) {
            [self fail:task reason:NSURLErrorCannotDecodeContentData];
            return;
        }
        [self headers:task type:@"application/wasm" length:length];
        active=[self.tasks containsObject:task];
    });
    if (!module) return;
    while (active && length) {
        @autoreleasepool {
            size_t count=MIN(length,4u*1024*1024);
            NSMutableData *data=[[NSMutableData alloc] initWithLength:count];
            size_t received=data ? folio_read_module(module,data.mutableBytes,count) : 0;
            length-=received;
            data.length=received;
            dispatch_sync(dispatch_get_main_queue(), ^{
                active=NO;
                if (![self.tasks containsObject:task]) return;
                if (!received) {
                    [self fail:task reason:NSURLErrorCannotDecodeContentData];
                    return;
                }
                [task didReceiveData:data];
                if (![self.tasks containsObject:task]) return;
                if (!length) {
                    [self.tasks removeObject:task];
                    [task didFinish];
                } else active=YES;
            });
        }
    }
    folio_release_module(module);
}
- (void)webView:(WKWebView *)view startURLSchemeTask:(id<WKURLSchemeTask>)task {
    NSURL *url=task.request.URL;
    NSString *path=url.path;
    if (!local(url) || ![task.request.HTTPMethod isEqual:@"GET"] || !path.length) {
        [task didFailWithError:[NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorBadURL userInfo:nil]];
        return;
    }
    [self.tasks addObject:task];
    NSString *input=self.grants[path];
    [self.grants removeObjectForKey:path];
    NSString *root=self.root;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
        NSData *data;
        NSString *type=mime(path);
        if (input) {
            // A document is data only. It may never become a script or HTML resource.
            type=@"application/octet-stream";
            NSDictionary *attr=[NSFileManager.defaultManager attributesOfItemAtPath:input error:nil];
            if ([attr.fileType isEqual:NSFileTypeRegular] && attr.fileSize<=512ULL*1024*1024)
                data=[NSData dataWithContentsOfFile:input options:NSDataReadingMappedIfSafe error:nil];
        } else if ([path hasPrefix:@"/vendor/studio/"] && [path.pathExtension isEqual:@"gz"]) {
            NSString *key=path.lastPathComponent.stringByDeletingPathExtension;
            [self loadModule:key task:task];
            return;
        } else {
            NSString *file=[root stringByAppendingPathComponent:path].stringByStandardizingPath.stringByResolvingSymlinksInPath;
            if ([file hasPrefix:[root stringByAppendingString:@"/"]] && ![path hasPrefix:@"/_file/"])
                data=[NSData dataWithContentsOfFile:file options:NSDataReadingMappedIfSafe error:nil];
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            if (![self.tasks containsObject:task]) return;
            if (!data) {
                [self fail:task reason:NSURLErrorFileDoesNotExist];
                return;
            }
            [self headers:task type:type length:data.length];
            if (![self.tasks containsObject:task]) return;
            if (data.length) [task didReceiveData:data];
            if (![self.tasks containsObject:task]) return;
            [self.tasks removeObject:task];
            [task didFinish];
        });
    });
}
- (void)webView:(WKWebView *)view stopURLSchemeTask:(id<WKURLSchemeTask>)task {
    [self.tasks removeObject:task];
}
- (void)webView:(WKWebView *)view runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
   initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))handler {
    NSOpenPanel *panel=NSOpenPanel.openPanel;
    panel.allowsMultipleSelection=parameters.allowsMultipleSelection;
    panel.canChooseDirectories=NO;
    [panel beginSheetModalForWindow:view.window completionHandler:^(NSModalResponse result) {
        handler(result==NSModalResponseOK ? panel.URLs : nil);
    }];
}
- (void)webView:(WKWebView *)view runJavaScriptAlertPanelWithMessage:(NSString *)message
   initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))handler {
    NSAlert *alert=[NSAlert new]; alert.messageText=message;
    [alert beginSheetModalForWindow:view.window completionHandler:^(NSModalResponse r){(void)r;handler();}];
}
- (void)webView:(WKWebView *)view runJavaScriptConfirmPanelWithMessage:(NSString *)message
   initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))handler {
    NSAlert *alert=[NSAlert new]; alert.messageText=message;
    [alert addButtonWithTitle:@"확인"]; [alert addButtonWithTitle:@"취소"];
    [alert beginSheetModalForWindow:view.window completionHandler:^(NSModalResponse r){handler(r==NSAlertFirstButtonReturn);}];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView { self.event=4; }
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    self.event=4;
}

- (void)send:(NSDictionary *)message {
    if (!self.ready) { [self.pending addObject:message]; return; }
    [self.view callAsyncJavaScript:@"return window.folioCommand(request)" arguments:@{@"request":message}
        inFrame:nil inContentWorld:WKContentWorld.pageWorld completionHandler:^(id value,NSError *failure) {
            (void)value;
            if (failure) NSLog(@"Folio editor: %@",failure.localizedDescription);
        }];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
    replyHandler:(void (^)(id, NSString *))reply {
    if (!message.frameInfo.mainFrame || !local(message.frameInfo.request.URL) ||
        ![message.frameInfo.request.URL.path isEqual:@"/index.html"] || ![message.body isKindOfClass:NSDictionary.class]) {
        reply(nil,@"잘못된 요청입니다."); return;
    }
    NSDictionary *body=message.body;
    NSString *op=body[@"op"];
    if ([op isEqual:@"ready"]) {
        self.ready=YES;
        for (NSDictionary *command in self.pending) [self send:command];
        [self.pending removeAllObjects];
    } else if ([op isEqual:@"closed"] && !self.saving) {
        self.event=1;
    } else if ([op isEqual:@"home"]) {
        self.event=2;
    } else if ([op isEqual:@"solid"]) {
        self.event=3;
    } else if ([op isEqual:@"save"]) {
        NSString *name=body[@"name"];
        NSNumber *size=body[@"size"];
        if (self.saving || ![FolioExport validSize:size] || !self.view.window || ![name isKindOfClass:NSString.class] ||
            name.length>240 || ![name isEqual:name.lastPathComponent] || [name hasPrefix:@"."] ||
            [name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location!=NSNotFound ||
            [name containsString:@":"] || [name containsString:@"\\"] || !name.pathExtension.length) {
            reply(nil,@"파일 이름과 저장 상태를 확인하세요."); return;
        }
        self.saving=YES;
        NSSavePanel *panel=NSSavePanel.savePanel;
        panel.nameFieldStringValue=name;
        panel.canCreateDirectories=YES;
        [panel beginSheetModalForWindow:self.view.window completionHandler:^(NSModalResponse result) {
            if (result!=NSModalResponseOK || !panel.URL) {
                self.saving=NO;
                reply(NSNull.null,nil);
            } else if (![name.pathExtension.lowercaseString isEqual:panel.URL.pathExtension.lowercaseString]) {
                self.saving=NO;
                reply(nil,@"파일 확장자를 유지하세요.");
            } else {
                NSURL *url=panel.URL;
                dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
                    FolioExport *writer=[[FolioExport alloc] initWithDestination:url size:size];
                    dispatch_async(dispatch_get_main_queue(), ^{
                        self.transfer=writer;
                        self.saving=writer!=nil;
                        if (writer) reply(url.lastPathComponent.precomposedStringWithCanonicalMapping,nil);
                        else reply(nil,@"임시 파일을 만들 수 없습니다. 저장 위치를 확인하세요.");
                    });
                });
            }
        }];
        return;
    } else if (self.transfer && ([op isEqual:@"append"] || [op isEqual:@"finish"] || [op isEqual:@"abort"])) {
        // Transfer exclusive ownership to this request. The next message is
        // accepted only after the previous write has completed.
        FolioExport *writer=self.transfer;
        self.transfer=nil;
        NSString *text=body[@"data"];
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0), ^{
            BOOL append=[op isEqual:@"append"];
            BOOL ok=YES;
            if (append) ok=[writer appendBase64:text];
            else if ([op isEqual:@"finish"]) ok=[writer finish];
            else [writer cancel];
            dispatch_async(dispatch_get_main_queue(), ^{
                if (ok && append) self.transfer=writer;
                else self.saving=NO;
                reply(ok ? @YES : nil,ok ? nil : @"파일을 저장하지 못했습니다. 파일 변경 여부와 저장 공간을 확인하세요.");
            });
        });
        return;
    } else {
        reply(nil,@"작업을 완료할 수 없습니다."); return;
    }
    reply(@YES,nil);
}
@end

void *folio_workspace(NSString *root) {
    FolioHost *host=[FolioHost new];
    host.root=root.stringByStandardizingPath.stringByResolvingSymlinksInPath;
    host.tasks=[NSMutableSet set];
    host.grants=[NSMutableDictionary dictionary];
    host.pending=[NSMutableArray array];
    WKWebViewConfiguration *config=[WKWebViewConfiguration new];
    [config setURLSchemeHandler:host forURLScheme:@"folio"];
#ifdef FOLIO_VISUAL_TESTS
    [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:
        @"window.addEventListener('error', e => document.documentElement.dataset.problem=e.message || e.target?.src || 'load',true); window.addEventListener('unhandledrejection',e=>document.documentElement.dataset.problem=String(e.reason));"
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
#endif
    [config.userContentController addScriptMessageHandlerWithReply:host contentWorld:WKContentWorld.pageWorld name:@"folio"];
    WKWebView *view=[[WKWebView alloc] initWithFrame:NSMakeRect(0,0,1024,670) configuration:config];
    host.view=view;
    view.navigationDelegate=host;
    view.UIDelegate=host;
    [view loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@"folio://localhost/index.html"]]];
    return (__bridge_retained void *)view;
}

void folio_send(WKWebView *view, NSString *action, NSString *file) {
    FolioHost *host=(FolioHost *)view.navigationDelegate;
    NSMutableDictionary *request=[@{@"action":action} mutableCopy];
    if (file) {
        NSString *url=[@"/_file/" stringByAppendingString:NSUUID.UUID.UUIDString];
        host.grants[url]=file;
        request[@"url"]=url;
        // Keep the actual filesystem path untouched. WebKit otherwise sees
        // decomposed Korean syllables for names returned by some volumes.
        request[@"name"]=file.lastPathComponent.precomposedStringWithCanonicalMapping;
    }
    [host send:request];
}
int folio_event(WKWebView *view) {
    FolioHost *host=(FolioHost *)view.navigationDelegate;
    int event=host.event; host.event=0;
    return event;
}
#ifdef FOLIO_VISUAL_TESTS
int folio_probe_succeeded(WKWebView *view) {
    return ((FolioHost *)view.navigationDelegate).succeeded;
}
void folio_probe(WKWebView *view,NSString *script) {
    [view evaluateJavaScript:script completionHandler:^(id value,NSError *err) {
        if ([value isEqual:@YES]) ((FolioHost *)view.navigationDelegate).succeeded=YES;
        else if (![value isEqual:@NO]) NSLog(@"Folio probe %@ %@",value,err);
    }];
}
#endif
