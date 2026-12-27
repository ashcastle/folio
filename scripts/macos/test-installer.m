#import <Cocoa/Cocoa.h>
static NSMutableDictionary *testDefaults;
static NSMutableArray *testCalls;
#define OFFICER_PLUGIN_TEST 1
#import "OfficerAssociations.m"
#if OFFICER_PREFLIGHT_PLUGIN
@interface OFMockInstallation : NSObject
@property(copy) NSString *targetVolumePath;
@property(strong) NSNumber *cli;
@end
@implementation OFMockInstallation
- (NSDictionary *)choiceDictionaryForIdentifier:(NSString *)identifier {
    NSCAssert([identifier isEqualToString:@"com.estimate.editor.cli.folio"], @"Check the optional CLI choice");
    return self.cli ? @{InstallerState_Choice_Installed:self.cli} : nil;
}
@end
@interface OFPreflightTestSection : OfficerPreflightSection
@property(strong) OFMockInstallation *state;
@end
@implementation OFPreflightTestSection
- (InstallerState *)installerState { return (InstallerState *)self.state; }
@end
int main(int argc, const char **argv) { @autoreleasepool {
    NSCAssert(argc == 4, @"Supply the disposable fixture folder");
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    NSString *fixtures = @(argv[3]);
    NSFileManager *manager = NSFileManager.defaultManager;
    NSString *root = [fixtures stringByAppendingPathComponent:@"mock-volume"];
    NSString *bin = [root stringByAppendingPathComponent:@"usr/local/bin"];
    NSString *receipts = [root stringByAppendingPathComponent:@"private/var/db/receipts"];
    NSString *apps = [root stringByAppendingPathComponent:@"Applications"];
    NSString *app = [apps stringByAppendingPathComponent:@"Folio.app"];
    NSString *folio = [bin stringByAppendingPathComponent:@"folio"];
    NSString *officer = [bin stringByAppendingPathComponent:@"officer"];
    NSString *current = [receipts stringByAppendingPathComponent:@"com.estimate.editor.cli.folio.plist"];
    NSString *legacy = [receipts stringByAppendingPathComponent:@"com.estimate.editor.cli.plist"];
    NSString *valid = [fixtures stringByAppendingPathComponent:@"cli"];
    NSString *foreign = [fixtures stringByAppendingPathComponent:@"another-program"];
    BOOL (^copy)(NSString *,NSString *) = ^BOOL(NSString *source,NSString *dest) {
        return [manager copyItemAtPath:source toPath:dest error:NULL];
    };
    BOOL (^linkTo)(NSString *,NSString *) = ^BOOL(NSString *path,NSString *target) {
        return [manager createSymbolicLinkAtPath:path withDestinationPath:target error:NULL];
    };
    void (^discard)(NSString *) = ^(NSString *path) {
        NSCAssert([path hasPrefix:[root stringByAppendingString:@"/"]] &&
            [manager removeItemAtPath:path error:NULL], @"Discard only a disposable fixture");
    };
    NSCAssert(![manager fileExistsAtPath:root], @"The test volume must be new");
    NSCAssert([manager createDirectoryAtPath:root withIntermediateDirectories:NO attributes:nil error:NULL], @"Create volume");
    OFPreflightTestSection *section = OFPreflightTestSection.new;
    section.state = OFMockInstallation.new;
    section.state.targetVolumePath = @"/";
    section.state.cli = @YES;
    OfficerPreflightPane *pane = (OfficerPreflightPane *)section.firstPane;
    pane.testRoot = root;
    BOOL (^forward)(void) = ^BOOL{ return [pane shouldExitPane:InstallerDirectionForward]; };
    NSCAssert(forward(), @"A first install may create the destination directories");
    for (NSString *dir in @[bin, receipts, apps]) {
        NSCAssert([manager createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:NULL], @"Create fixture directory");
    }
    NSCAssert(copy([fixtures stringByAppendingPathComponent:@"Folio.app"], app) && forward(), @"Existing signed Folio app");
    NSCAssert(copy(valid,folio) && !forward(), @"An unrelated file must never be claimed without a receipt");
    NSCAssert([@{@"PackageIdentifier":@"com.estimate.editor.cli.folio"} writeToFile:current atomically:YES], @"Receipt");
    NSCAssert(linkTo(officer,@"folio") && forward(), @"Ordinary Folio update and exact relative alias");
    [pane willEnterPane:InstallerDirectionForward];
    discard(folio);
    NSCAssert(!forward(), @"A dangling compatibility alias is a collision");
    NSCAssert(copy(foreign,folio) && !forward() && pane.message.stringValue.length, @"A receipt cannot authorize a replaced executable");
    NSCAssert([pane shouldExitPane:InstallerDirectionBackward], @"A conflict must allow going back");
    section.state.cli = @NO;
    NSCAssert(forward(), @"App-only installation preserves unrelated CLI files");
    section.state.cli = @YES;
    discard(folio);
    NSCAssert(linkTo(folio,valid) && !forward(), @"Reject a redirected program even when its target has the expected signature");
    discard(folio);
    NSCAssert(linkTo(folio,@"missing") && !forward(), @"Reject a broken command link");
    discard(folio);
    NSCAssert(copy(valid,folio) && forward(), @"Restored regular command");
    discard(officer);
    NSCAssert(linkTo(officer,@"./folio") && !forward(), @"Only the packaged alias is accepted");
    discard(officer);
    NSCAssert(linkTo(officer,@"folio2") && !forward(), @"An alias prefix must not match");
    discard(officer);
    NSCAssert([manager linkItemAtPath:folio toPath:officer error:NULL] && !forward(), @"A hard link is not a packaged alias");
    discard(officer);
    discard(folio);
    NSCAssert([@{@"PackageIdentifier":@"com.estimate.editor.cli"} writeToFile:legacy atomically:YES] &&
        copy(valid,officer) && forward(), @"Previous Officer CLI with a matching receipt");
    discard(officer);
    NSCAssert(copy(foreign,officer) && !forward(), @"A legacy receipt cannot replace another CLI");
    discard(officer);
    discard(bin);
    NSCAssert(linkTo(bin,apps) && !forward(), @"Reject redirected destination directories");
    section.state.cli = @NO;
    NSCAssert(forward(), @"A conflict in an unselected component cannot block an app-only update");
    discard(app);
    NSCAssert(linkTo(app,@"missing") && !forward(), @"Reject an app symlink");
    discard(app);
    NSCAssert(copy([fixtures stringByAppendingPathComponent:@"Folio.app"],app), @"Existing app");
    NSString *exe = [app stringByAppendingPathComponent:@"Contents/MacOS/Folio"];
    discard(exe);
    NSCAssert(copy(foreign,exe) && !forward(), @"Matching Info.plist does not authorize replacing a different executable");
    discard(app);
    section.state.cli = nil;
    NSCAssert(!forward(), @"Unknown selection fails safely");
    section.state.cli = @NO;
    section.state.targetVolumePath = @"/Volumes/Other";
    NSCAssert(!forward() && [pane shouldExitPane:InstallerDirectionBackward], @"Keep unknown targets unchanged");
    puts("Installer GUI destination and update checks: PASS");
} }
#else
OSStatus OFTestSetDefault(CFStringRef type, LSRolesMask roles, CFStringRef handler) {
    NSCAssert(roles == (kLSRolesViewer|kLSRolesEditor), @"Only document roles may be changed");
    NSCAssert(!UTTypeConformsTo(type,kUTTypeHTML) && !UTTypeConformsTo(type,kUTTypeURL), @"Browser content types must never be changed");
    testDefaults[(__bridge NSString *)type]=(__bridge NSString *)handler;[testCalls addObject:(__bridge NSString *)type];return noErr;
}
CFStringRef OFTestCopyDefault(CFStringRef type, LSRolesMask roles) { return (__bridge_retained CFStringRef)testDefaults[(__bridge NSString *)type]; }
@interface OFState : NSObject
@property BOOL installSucceeded;
@property BOOL installStarted;
@property(copy) NSString *targetVolumePath;
@end
@implementation OFState @end
#if !OFFICER_RESULT_PLUGIN
@interface OFSection : OfficerChoicesSection
#else
@interface OFSection : OfficerApplySection
#endif
@property(strong) NSMutableDictionary *session;
@property(strong) NSBundle *resources;
@property(strong) OFState *state;
@end
@implementation OFSection
- (NSMutableDictionary *)sharedDictionary{return self.session;}
- (NSBundle *)bundle{return self.resources;}
- (InstallerState *)installerState{return (InstallerState *)self.state;}
@end
int main(int argc,const char **argv){@autoreleasepool{
    [NSApplication sharedApplication];[NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    testDefaults=NSMutableDictionary.dictionary;testCalls=NSMutableArray.array;
    NSBundle *bundle=[NSBundle bundleWithPath:@(argv[1])];NSArray *types=OFTypes(bundle);
    NSCAssert(types.count==17,@"All 17 document extensions must be offered");
    NSCAssert(OFContentType(@"html")==NULL && OFContentType(@"htm")==NULL && OFContentType(@"https")==NULL,@"Browser extensions are forbidden");
    OFSection *section=OFSection.new;section.session=NSMutableDictionary.dictionary;section.resources=bundle;section.state=OFState.new;section.state.targetVolumePath=@"/";
#if !OFFICER_RESULT_PLUGIN
    OfficerChoicesPane *pane=(OfficerChoicesPane *)section.firstPane;[pane contentView];
    NSCAssert(pane.boxes.count==17,@"Native installer page must have 17 checkboxes");
    for(NSButton *box in pane.boxes)NSCAssert(box.state==NSControlStateValueOn,@"Default checkboxes must be checked");
    pane.boxes[0].state=NSControlStateValueOff;[pane shouldExitPane:InstallerDirectionForward];
    NSCAssert([section.session[OFSelectionKey] count]==16,@"Unchecked extension must not be requested");
    [pane checkInstall];NSCAssert(testCalls.count==0,@"Before successful installation no defaults may change");
    section.state.installStarted=YES;section.state.installSucceeded=YES;[pane checkInstall];NSCAssert(testCalls.count==16,@"Only selected document types are applied after success");
    [pane checkInstall];NSCAssert(testCalls.count==16,@"The same installation must not apply twice");
    [pane willEnterPane:InstallerDirectionBackward];NSCAssert(!section.session[OFConfirmedKey],@"Going back clears confirmation");
#else
    OfficerApplyPane *pane=(OfficerApplyPane *)section.firstPane;[pane didEnterPane:InstallerDirectionForward];
    NSCAssert(testCalls.count==0,@"Skipped selection pane must preserve defaults");
    [section.session removeObjectForKey:OFResultKey];section.session[OFConfirmedKey]=@YES;section.session[OFSelectionKey]=@[@"pdf"];section.state.installStarted=YES;section.state.installSucceeded=YES;
    [pane didEnterPane:InstallerDirectionForward];NSCAssert(testCalls.count==1,@"Final installer pane applies a confirmed selection");
    NSCAssert(pane.setup.hidden,@"Do not offer connection settings when the CLI was not installed");
    pane.testCommand=@(argv[2]);
    [pane didEnterPane:InstallerDirectionForward];
    OFToolSetup *tools=pane.setup;
    NSCAssert(!tools.hidden&&!tools.settingsButton.enabled,@"Wait for the user to choose a folder");
    NSCAssert(!OFMatchesCLI(pane.testCommand,[@"" stringByPaddingToLength:64 withString:@"0" startingAtIndex:0]),@"Never offer a mismatched CLI");
    [tools useFolder:[NSURL fileURLWithPath:@"/" isDirectory:YES]];
    NSCAssert(!tools.settingsButton.enabled,@"System root is not a workspace");
    [tools useFolder:[NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES]];
    NSCAssert(tools.settingsButton.enabled&&tools.allowWrite.state==NSControlStateValueOff,@"Copy settings default to read only");
    NSString *testPath=@"/작업 폴더/보고서 \"겨울\" 2026";
    tools.directory=testPath;
    tools.testBoard=[NSPasteboard pasteboardWithUniqueName];
    [tools.settingsButton performClick:nil];
    NSCAssert([[tools.testBoard stringForType:NSPasteboardTypeString] isEqualToString:tools.configuration],@"Only copy settings on a user action");
    NSCAssert([tools.configuration containsString:@"[mcp_servers.folio]"]&&
        [tools.configuration containsString:@"--read-only"]&&[tools.configuration containsString:@"\\\"겨울\\\""],@"Codex read-only settings");
    [tools.format selectItemAtIndex:1];
    for(int editable=0;editable<=1;editable++){
        tools.allowWrite.state=editable?NSControlStateValueOn:NSControlStateValueOff;
        [tools refresh:nil];
        [tools.settingsButton performClick:nil];
        NSData *data=[[tools.testBoard stringForType:NSPasteboardTypeString] dataUsingEncoding:NSUTF8StringEncoding];
        NSDictionary *result=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil][@"mcpServers"][@"folio"];
        NSArray *args=result[@"args"];
        NSCAssert([result[@"command"] isEqualToString:OFCommand]&&[args[2] isEqualToString:testPath]&&
                  [args containsObject:@"--read-only"]==!editable,@"MCP settings match the user's choice");
    }
    [tools.testBoard releaseGlobally];
    NSCAssert(testCalls.count==1,@"Config selection never reapplies file associations");
    NSString *shot=NSProcessInfo.processInfo.environment[@"OFFICER_INSTALLER_SHOT"];
    if(shot){
        [tools.format selectItemAtIndex:0];
        tools.allowWrite.state=NSControlStateValueOff;
        tools.folderLabel.stringValue=testPath;
        [tools refresh:nil];
        NSWindow *window=[[NSWindow alloc]initWithContentRect:pane.page.bounds styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        NSView *background=window.contentView;
        background.wantsLayer=YES;
        background.layer.backgroundColor=[NSColor colorWithWhite:.96 alpha:1].CGColor;
        [background addSubview:pane.page];
        window.appearance=[NSAppearance appearanceNamed:NSAppearanceNameAqua];
        [window.contentView layoutSubtreeIfNeeded];
        [window displayIfNeeded];
        NSBitmapImageRep *image=[[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:920 pixelsHigh:620 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        image.size=background.bounds.size;
        [background cacheDisplayInRect:background.bounds toBitmapImageRep:image];
        NSData *png=[image representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        NSCAssert([png writeToFile:shot atomically:YES],@"Installer snapshot");
    }
    section.state.installSucceeded=NO;
    [pane didEnterPane:InstallerDirectionForward];
    NSCAssert(pane.setup.hidden,@"No connection offered after a cancelled install");
#endif
    [testCalls removeAllObjects];
    NSCAssert([OFApply(@[@"pdf",@"html"],types,YES,@"/")[@"applied"] integerValue]==0 && testCalls.count==0,@"Invalid selection must be rejected before any changes");
    OFApply(@[@"pdf"],types,NO,@"/");OFApply(@[@"pdf"],types,YES,@"/Volumes/Other");OFApply(@[],types,YES,@"/");
    NSCAssert(testCalls.count==0,@"Cancelled, other-volume and empty installations must preserve defaults");
    puts(OFFICER_RESULT_PLUGIN?"Installer result pane: PASS":"Installer checkbox page and success-only apply: PASS");
}}
#endif
