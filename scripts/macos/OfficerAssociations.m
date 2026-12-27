#import <Cocoa/Cocoa.h>
#import <InstallerPlugins/InstallerPlugins.h>
#import <CoreServices/CoreServices.h>
#include <unistd.h>

#if OFFICER_PREFLIGHT_PLUGIN
#import <Security/Security.h>
#include <errno.h>
#include <sys/stat.h>

// This is a read-only Installer.app check. Distribution predicates alone
// follow links and cannot distinguish a replaced program from an old receipt.
typedef NS_ENUM(NSInteger, OFLocation) { OFReady, OFAppConflict, OFCLIConflict, OFUnknownChoice };
typedef NS_ENUM(NSInteger, OFEntry) { OFMissing, OFFolder, OFRegular, OFLink, OFUnexpected };

static OFEntry OFEntryAt(NSString *path) {
    struct stat info;
    if (lstat(path.fileSystemRepresentation, &info) != 0) return errno == ENOENT ? OFMissing : OFUnexpected;
    if (S_ISDIR(info.st_mode)) return OFFolder;
    if (S_ISLNK(info.st_mode)) return OFLink;
    if (S_ISREG(info.st_mode) && info.st_nlink == 1) return OFRegular;
    return OFUnexpected;
}

static BOOL OFDirectoryChain(NSString *base, NSString *relative) {
    for (NSString *part in relative.pathComponents) {
        base = [base stringByAppendingPathComponent:part];
        OFEntry kind = OFEntryAt(base);
        if (kind == OFMissing) return YES;
        if (kind != OFFolder) return NO;
    }
    return YES;
}

// Check executable contents and the signing identifier without running
// the existing binary. An ad hoc signature does not establish publisher identity.
static BOOL OFCodeMatches(NSString *path, BOOL bundle) {
    NSString *requirement = bundle ? @"identifier \"com.estimate.editor\"" : @"identifier \"com.estimate.editor.cli\"";
    NSURL *url = [NSURL fileURLWithPath:path isDirectory:bundle];
    SecStaticCodeRef code = NULL;
    SecRequirementRef rule = NULL;
    SecCSFlags flags = kSecCSStrictValidate | kSecCSCheckAllArchitectures;
    if (bundle) flags |= kSecCSDoNotValidateResources;
    BOOL valid = SecRequirementCreateWithString((__bridge CFStringRef)requirement, kSecCSDefaultFlags, &rule) == errSecSuccess
        && SecStaticCodeCreateWithPath((__bridge CFURLRef)url, kSecCSDefaultFlags, &code) == errSecSuccess
        && SecStaticCodeCheckValidity(code, flags, rule) == errSecSuccess;
    if (code) CFRelease(code);
    if (rule) CFRelease(rule);
    return valid;
}

static BOOL OFAppDestination(NSString *root) {
    if (!OFDirectoryChain(root, @"Applications")) return NO;
    NSString *app = [root stringByAppendingPathComponent:@"Applications/Folio.app"];
    OFEntry kind = OFEntryAt(app);
    if (kind == OFMissing) return YES;
    if (kind != OFFolder || !OFDirectoryChain(app, @"Contents/MacOS")) return NO;
    NSString *plist = [app stringByAppendingPathComponent:@"Contents/Info.plist"];
    if (OFEntryAt(plist) != OFRegular) return NO;
    NSDictionary *info = [NSDictionary dictionaryWithContentsOfFile:plist];
    NSString *name = info[@"CFBundleExecutable"];
    if (![@"com.estimate.editor" isEqual:info[@"CFBundleIdentifier"]] ||
        ![name isKindOfClass:NSString.class] || !name.length || ![name isEqual:name.lastPathComponent]) return NO;
    NSString *executable = [[app stringByAppendingPathComponent:@"Contents/MacOS"] stringByAppendingPathComponent:name];
    return OFEntryAt(executable) == OFRegular && access(executable.fileSystemRepresentation, X_OK) == 0 &&
           OFCodeMatches(app, YES);
}

static BOOL OFCLIDestination(NSString *root) {
    if (!OFDirectoryChain(root, @"usr/local/bin")) return NO;
    NSString *bin = [root stringByAppendingPathComponent:@"usr/local/bin"];
    NSString *folio = [bin stringByAppendingPathComponent:@"folio"];
    NSString *officer = [bin stringByAppendingPathComponent:@"officer"];
    OFEntry command = OFEntryAt(folio), alias = OFEntryAt(officer);
    if (command == OFMissing && alias == OFMissing) return YES;
    if (!OFDirectoryChain(root, @"private/var/db/receipts")) return NO;
    NSString *receipts = [root stringByAppendingPathComponent:@"private/var/db/receipts"];
    if (command != OFMissing) {
        if (command != OFRegular || access(folio.fileSystemRepresentation, X_OK) != 0 ||
            OFEntryAt([receipts stringByAppendingPathComponent:@"com.estimate.editor.cli.folio.plist"]) != OFRegular ||
            !OFCodeMatches(folio, NO)) return NO;
    }
    if (alias == OFMissing) return YES;
    if (alias == OFLink) {
        // Match the exact relative link shipped by the Folio component.
        char target[6];
        return command == OFRegular && readlink(officer.fileSystemRepresentation, target, sizeof(target)) == 5
            && memcmp(target, "folio", 5) == 0;
    }
    // The legacy Officer package installed a real program at this name.
    return alias == OFRegular && access(officer.fileSystemRepresentation, X_OK) == 0 &&
           OFEntryAt([receipts stringByAppendingPathComponent:@"com.estimate.editor.cli.plist"]) == OFRegular &&
           OFCodeMatches(officer, NO);
}

static NSString *OFLocationText(NSString *ko, NSString *en) {
    return [NSLocale.preferredLanguages.firstObject.lowercaseString hasPrefix:@"ko"] ? ko : en;
}

@interface OfficerPreflightPane : InstallerPane
@property(nonatomic,strong) NSView *page;
@property(nonatomic,strong) NSTextField *message;
#if OFFICER_PLUGIN_TEST
@property(nonatomic,copy) NSString *testRoot;
#endif
@end
@implementation OfficerPreflightPane
- (NSString *)title { return OFLocationText(@"설치 위치 확인", @"Check install locations"); }
- (NSView *)contentView {
    if (!_page) {
        _page = [[NSView alloc] initWithFrame:NSMakeRect(0,0,460,310)];
        _message = [NSTextField wrappingLabelWithString:@""];
        _message.frame = NSMakeRect(0,10,460,280);
        _message.font = [NSFont systemFontOfSize:13];
        [_page addSubview:_message];
    }
    return _page;
}
- (OFLocation)checkLocation {
    InstallerState *state = self.section.installerState;
    NSDictionary *cli = [state choiceDictionaryForIdentifier:@"com.estimate.editor.cli.folio"];
    NSNumber *selected = cli[InstallerState_Choice_Installed];
    if (![state.targetVolumePath isEqualToString:@"/"] || ![selected isKindOfClass:NSNumber.class]) return OFUnknownChoice;
#if OFFICER_PLUGIN_TEST
    NSString *root = self.testRoot;
    if (!root.length || [root isEqualToString:@"/"]) return OFUnknownChoice;
#else
    NSString *root = @"/";
#endif
    if (!OFAppDestination(root)) return OFAppConflict;
    if (selected.boolValue && !OFCLIDestination(root)) return OFCLIConflict;
    return OFReady;
}
- (BOOL)refreshLocation {
    [self contentView];
    OFLocation location = [self checkLocation];
    switch (location) {
        case OFReady:
            self.message.stringValue = OFLocationText(@"선택한 설치 위치를 확인했습니다.\n\n앱은 /Applications/Folio.app에 설치됩니다. CLI를 선택하면 /usr/local/bin에 folio 명령과 호환용 officer 명령을 설치합니다.",
                @"The selected locations are ready.\n\nFolio installs in /Applications/Folio.app. If you selected the CLI, the folio command and its officer alias install in /usr/local/bin.");
            break;
        case OFAppConflict:
            self.message.stringValue = OFLocationText(@"기존 /Applications/Folio.app의 경로나 실행 파일을 확인할 수 없습니다. 기존 항목을 보호하기 위해 설치를 중단합니다.",
                @"The path or executable at /Applications/Folio.app could not be verified. Installation is blocked to protect the existing item.");
            break;
        case OFCLIConflict:
            self.message.stringValue = OFLocationText(@"기존 명령을 보호하기 위해 CLI 설치를 중단합니다.\n\n/usr/local/bin/folio와 /usr/local/bin/officer의 파일이나 링크를 확인하세요. 앱만 설치하려면 뒤로 돌아가 ‘Folio CLI 함께 설치’를 해제하세요.",
                @"CLI installation is blocked to protect existing commands.\n\nCheck the files or links at /usr/local/bin/folio and /usr/local/bin/officer. To install only the app, go back and deselect the Folio CLI.");
            break;
        case OFUnknownChoice:
            self.message.stringValue = OFLocationText(@"선택한 설치 항목이나 대상 볼륨을 확인할 수 없습니다. 뒤로 돌아가 설치 항목을 다시 확인하세요.",
                @"The selected components or target volume could not be verified. Go back and review your choices.");
            break;
    }
    return location == OFReady;
}
- (void)willEnterPane:(InstallerSectionDirection)direction { [self refreshLocation]; }
- (BOOL)shouldExitPane:(InstallerSectionDirection)direction {
    return direction == InstallerDirectionBackward || [self refreshLocation];
}
@end
@interface OfficerPreflightSection : InstallerSection
@property(nonatomic,strong) InstallerPane *pane;
@end
@implementation OfficerPreflightSection
- (NSString *)title { return OFLocationText(@"설치 위치 확인", @"Check install locations"); }
- (InstallerPane *)firstPane {
    if (!_pane) _pane = [[OfficerPreflightPane alloc] initWithSection:self];
    return _pane;
}
@end
#else
static NSString *const OFSelectionKey = @"Officer.SelectedFileExtensions";
static NSString *const OFConfirmedKey = @"Officer.FileSelectionConfirmed";
static NSString *const OFResultKey = @"Officer.FileSelectionResult";
static BOOL OFWebExtension(NSString *ext) {
    return [@[@"html",@"htm",@"xhtml",@"xht",@"shtml",@"mhtml",@"webarchive",@"url",@"webloc",@"http",@"https"] containsObject:ext.lowercaseString];
}
static NSArray<NSDictionary *> *OFTypes(NSBundle *bundle) {
    NSArray *raw = [NSArray arrayWithContentsOfURL:[bundle URLForResource:@"FileTypes" withExtension:@"plist"]];
    NSMutableArray *types = NSMutableArray.array;
    for (NSDictionary *item in raw) {
        NSString *ext = item[@"extension"];
        if ([ext isKindOfClass:NSString.class] && !OFWebExtension(ext) && ext.length > 0 && ext.length < 16 && [ext rangeOfCharacterFromSet:NSCharacterSet.alphanumericCharacterSet.invertedSet].location == NSNotFound) [types addObject:item];
    }
    return types;
}
static CFStringRef OFContentType(NSString *ext) {
    if (OFWebExtension(ext)) return NULL;
    CFStringRef kind = UTTypeCreatePreferredIdentifierForTag(kUTTagClassFilenameExtension, (__bridge CFStringRef)ext, NULL);
    if (kind && (UTTypeConformsTo(kind, kUTTypeHTML) || UTTypeConformsTo(kind, kUTTypeURL) || CFEqual(kind, CFSTR("public.xhtml")))) { CFRelease(kind); return NULL; }
    return kind;
}
#if OFFICER_PLUGIN_TEST
extern OSStatus OFTestSetDefault(CFStringRef type, LSRolesMask roles, CFStringRef handler);
extern CFStringRef OFTestCopyDefault(CFStringRef type, LSRolesMask roles);
#define OFSetDefault OFTestSetDefault
#define OFCopyDefault OFTestCopyDefault
#else
#define OFSetDefault LSSetDefaultRoleHandlerForContentType
#define OFCopyDefault LSCopyDefaultRoleHandlerForContentType
#endif
static NSDictionary *OFApply(NSArray<NSString *> *selected, NSArray<NSDictionary *> *types, BOOL succeeded, NSString *target) {
    if (!succeeded || ![target isEqualToString:@"/"] || geteuid() == 0) return @{@"applied":@0,@"errors":@[@"설치가 완료되지 않아 파일 연결을 변경하지 않았습니다."]};
    NSSet *allowed = [NSSet setWithArray:[types valueForKey:@"extension"]];
    for (NSString *ext in selected) if (![ext isKindOfClass:NSString.class] || ![allowed containsObject:ext] || OFWebExtension(ext)) return @{@"applied":@0,@"errors":@[@"지원하지 않는 파일 연결 요청을 거부했습니다."]};
    if (!selected.count) return @{@"applied":@0,@"errors":@[]};
#if !OFFICER_PLUGIN_TEST
    NSURL *app = [NSURL fileURLWithPath:@"/Applications/Folio.app" isDirectory:YES];
    OSStatus registration = LSRegisterURL((__bridge CFURLRef)app, true);
    if (registration != noErr) return @{@"applied":@0,@"errors":@[@"설치된 Folio의 등록에 실패했습니다."]};
#endif
    NSMutableArray *errors = NSMutableArray.array;
    NSUInteger applied = 0;
    // Only document Viewer/Editor roles. No URL-scheme setter exists here.
    LSRolesMask roles = kLSRolesViewer | kLSRolesEditor;
    for (NSString *ext in [NSOrderedSet orderedSetWithArray:selected]) {
        CFStringRef kind = OFContentType(ext);
        if (!kind) { [errors addObject:[NSString stringWithFormat:@".%@: 웹 형식 또는 알 수 없는 형식은 연결하지 않습니다.",ext]]; continue; }
        OSStatus status = OFSetDefault(kind, roles, CFSTR("com.estimate.editor"));
        CFStringRef actual = OFCopyDefault(kind, roles);
        if (status == noErr && actual && CFStringCompare(actual,CFSTR("com.estimate.editor"),kCFCompareCaseInsensitive)==kCFCompareEqualTo) applied++;
        else [errors addObject:[NSString stringWithFormat:@".%@: 연결하지 못했습니다. 오류 %d",ext,(int)status]];
        if (actual) CFRelease(actual); CFRelease(kind);
    }
    return @{@"applied":@(applied),@"errors":errors};
}
static NSTextField *OFLabel(NSString *text, NSRect frame, CGFloat size) {
    NSTextField *label = [NSTextField wrappingLabelWithString:text]; label.frame = frame; label.font = [NSFont systemFontOfSize:size]; return label;
}

#if !OFFICER_RESULT_PLUGIN
@interface OfficerChoicesPane : InstallerPane
@property(nonatomic,strong) NSView *page;
@property(nonatomic,strong) NSArray<NSButton *> *boxes;
@property(nonatomic,strong) NSTimer *installTimer;
@end
@implementation OfficerChoicesPane
- (NSString *)title { return @"지원하는 파일을 Folio로 열기"; }
- (NSView *)contentView {
    if (!_page) {
        _page = [[NSView alloc] initWithFrame:NSMakeRect(0,0,460,310)];
        [_page addSubview:OFLabel(@"Folio로 열 파일을 선택하세요. 체크하지 않은 형식의 기존 연결은 유지합니다.",NSMakeRect(0,271,460,38),12)];
        NSArray *types = OFTypes(self.section.bundle); NSMutableArray *boxes=NSMutableArray.array;
        [types enumerateObjectsUsingBlock:^(NSDictionary *item,NSUInteger index,BOOL *stop){
            NSButton *box=[NSButton checkboxWithTitle:[NSString stringWithFormat:@".%@  %@",item[@"extension"],item[@"name"]] target:nil action:nil];
            box.frame=NSMakeRect((index%2)*232,245-(index/2)*24,226,23);box.state=NSControlStateValueOn;box.identifier=item[@"extension"];box.toolTip=box.title;
            [boxes addObject:box];[self.page addSubview:box];
        }];
        _boxes=boxes;
        NSButton *all=[NSButton buttonWithTitle:@"전체 선택" target:self action:@selector(selectAll:)];all.frame=NSMakeRect(0,24,90,28);[_page addSubview:all];
        NSButton *none=[NSButton buttonWithTitle:@"전체 해제" target:self action:@selector(selectNone:)];none.frame=NSMakeRect(96,24,90,28);[_page addSubview:none];
        [_page addSubview:OFLabel(@"웹 페이지·웹 주소 및 기본 브라우저 연결은 변경하지 않습니다.",NSMakeRect(0,0,460,23),11)];
    }
    return _page;
}
- (NSView *)initialKeyView { [self contentView]; return self.boxes.firstObject; }
- (void)selectAll:(id)sender { for(NSButton *box in self.boxes)box.state=NSControlStateValueOn; }
- (void)selectNone:(id)sender { for(NSButton *box in self.boxes)box.state=NSControlStateValueOff; }
- (void)willEnterPane:(InstallerSectionDirection)direction { [self.installTimer invalidate];self.installTimer=nil;[self.section.sharedDictionary removeObjectForKey:OFConfirmedKey]; }
- (void)checkInstall {
    if(self.section.installerState.installStarted && self.section.installerState.installSucceeded && [self.section.sharedDictionary[OFConfirmedKey] boolValue]){
        NSMutableDictionary *shared=self.section.sharedDictionary;
        if(!shared[OFResultKey])shared[OFResultKey]=OFApply(shared[OFSelectionKey]?:@[],OFTypes(self.section.bundle),YES,self.section.installerState.targetVolumePath);
        [self.installTimer invalidate];self.installTimer=nil;
    }
}
- (BOOL)shouldExitPane:(InstallerSectionDirection)direction {
    NSMutableDictionary *shared=self.section.sharedDictionary;
    if(direction==InstallerDirectionForward){
        NSMutableArray *selected=NSMutableArray.array;for(NSButton *box in self.boxes)if(box.state==NSControlStateValueOn)[selected addObject:box.identifier];
        shared[OFSelectionKey]=selected;shared[OFConfirmedKey]=@YES;
        [self.installTimer invalidate];__weak OfficerChoicesPane *weakSelf=self;
        self.installTimer=[NSTimer scheduledTimerWithTimeInterval:.3 repeats:YES block:^(NSTimer *timer){[weakSelf checkInstall];}];
        [NSRunLoop.currentRunLoop addTimer:self.installTimer forMode:NSRunLoopCommonModes];
    }else{[self.installTimer invalidate];self.installTimer=nil;[shared removeObjectForKey:OFConfirmedKey];}
    return YES;
}
@end
@interface OfficerChoicesSection : InstallerSection
@property(nonatomic,strong) InstallerPane *pane;
@end
@implementation OfficerChoicesSection
- (NSString *)title { return @"Folio로 열기"; }
- (InstallerPane *)firstPane { if(!_pane)_pane=[[OfficerChoicesPane alloc] initWithSection:self];return _pane; }
@end
#else
#import "OfficerMCP.h"

@interface OfficerApplyPane : InstallerPane
@property(nonatomic,strong) NSView *page;
@property(nonatomic,strong) NSScrollView *summary;
@property(nonatomic,strong) NSTextView *status;
@property(nonatomic,strong) OFToolSetup *setup;
#if OFFICER_PLUGIN_TEST
@property(nonatomic,copy) NSString *testCommand;
#endif
@end
@implementation OfficerApplyPane
- (NSString *)title { return @"설치 결과"; }
- (NSView *)contentView {
    if(!_page){
        _page=[[NSView alloc]initWithFrame:NSMakeRect(0,0,460,310)];
        _summary=[[NSScrollView alloc]initWithFrame:_page.bounds];
        _summary.hasVerticalScroller=YES;_summary.autohidesScrollers=YES;_summary.drawsBackground=NO;
        _status=[[NSTextView alloc]initWithFrame:_summary.bounds];
        _status.editable=NO;_status.font=[NSFont systemFontOfSize:13];
        _status.drawsBackground=NO;_status.textColor=NSColor.labelColor;
        _status.textContainer.lineFragmentPadding=0;
        _status.autoresizingMask=NSViewWidthSizable;
        _status.textContainer.widthTracksTextView=YES;
        _status.verticallyResizable=YES;_summary.documentView=_status;
        [_page addSubview:_summary];
        _setup=[[OFToolSetup alloc]initWithFrame:NSMakeRect(0,0,460,200)];
        _setup.hidden=YES;[_page addSubview:_setup];
    }
    return _page;
}
- (void)didEnterPane:(InstallerSectionDirection)direction {
    [self contentView];NSMutableDictionary *shared=self.section.sharedDictionary;
    NSDictionary *result=shared[OFResultKey];
    if(!result){
        if(![shared[OFConfirmedKey] boolValue])result=@{@"applied":@0,@"errors":@[@"파일 선택 단계가 확인되지 않아 기존 연결을 유지했습니다."]};
        else result=OFApply(shared[OFSelectionKey]?:@[],OFTypes(self.section.bundle),self.section.installerState.installStarted && self.section.installerState.installSucceeded,self.section.installerState.targetVolumePath);
        shared[OFResultKey]=result;
    }
    NSArray *errors=result[@"errors"];
    NSString *expected=[self.section.bundle objectForInfoDictionaryKey:@"OfficerCLIHash"];
    NSString *command=OFCommand;
#if OFFICER_PLUGIN_TEST
    command=self.testCommand;
#endif
    InstallerState *state=self.section.installerState;
    BOOL present=command&&state.installStarted&&state.installSucceeded&&[state.targetVolumePath isEqualToString:@"/"]&&OFMatchesCLI(command,expected);
    self.setup.hidden=!present;
    NSString *message=[result[@"applied"] integerValue]>0
        ? [NSString stringWithFormat:@"선택한 파일 형식 %@개를 Folio에 연결했습니다.",result[@"applied"]]
        : @"기존 파일 연결을 유지했습니다.";
    NSMutableArray<NSString *> *lines=[NSMutableArray arrayWithObjects:message,@"기본 브라우저와 웹 주소 연결은 변경하지 않습니다.",nil];
    if (present) {
        NSString *version=[self.section.bundle objectForInfoDictionaryKey:@"CFBundleVersion"] ?: @"";
        [lines addObject:[NSString stringWithFormat:@"\nOfficer CLI %@    %@",version,OFCommand]];
    }
    [lines addObjectsFromArray:errors?:@[]];
    self.status.string=[lines componentsJoinedByString:@"\n"];
    self.summary.frame=present?NSMakeRect(0,206,460,104):self.page.bounds;
    self.status.minSize=NSMakeSize(0,NSHeight(self.summary.bounds));
    [self.status sizeToFit];
    [self.status scrollRangeToVisible:NSMakeRange(0,0)];
}
@end
@interface OfficerApplySection : InstallerSection
@property(nonatomic,strong) InstallerPane *pane;
@end
@implementation OfficerApplySection
- (NSString *)title { return @"설치 결과"; }
- (InstallerPane *)firstPane { if(!_pane)_pane=[[OfficerApplyPane alloc]initWithSection:self];return _pane; }
@end
#endif
#endif
