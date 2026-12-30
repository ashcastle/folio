// Optional, local Installer.app UI. No subprocess, settings writes or account access.
#import <CommonCrypto/CommonDigest.h>
#include <fcntl.h>
#include <sys/stat.h>

static NSString *const OFCommand = @"/usr/local/bin/folio";

static BOOL OFMatchesCLI(NSString *path, NSString *expected) {
    if (expected.length != CC_SHA256_DIGEST_LENGTH * 2) return NO;
    int fd = open(path.fileSystemRepresentation, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0) return NO;
    struct stat info;
    BOOL ok = fstat(fd, &info) == 0 && S_ISREG(info.st_mode) && (info.st_mode & S_IXUSR)
        // Includes the seven signed, compressed CLI engines.
        && info.st_size > 0 && info.st_size <= 320*1024*1024;
    CC_SHA256_CTX ctx;
    CC_SHA256_Init(&ctx);
    uint8_t block[32768], digest[CC_SHA256_DIGEST_LENGTH];
    off_t remaining = ok ? info.st_size : 0;
    while (remaining > 0) {
        ssize_t size = read(fd, block, MIN((off_t)sizeof(block), remaining));
        if (size < 0 && errno == EINTR) continue;
        if (size <= 0) { ok = NO; break; }
        CC_SHA256_Update(&ctx, block, (CC_LONG)size);
        remaining -= size;
    }
    if (ok && read(fd,block,1) != 0) ok=NO;
    close(fd);
    if (!ok) return NO;
    CC_SHA256_Final(digest, &ctx);
    NSMutableString *actual = NSMutableString.string;
    for (unsigned i=0; i<sizeof(digest); i++) [actual appendFormat:@"%02x",digest[i]];
    return [expected isEqualToString:actual];
}

static NSString *OFJSON(id value) {
    NSData *data=[NSJSONSerialization dataWithJSONObject:value
        options:NSJSONWritingWithoutEscapingSlashes|NSJSONWritingSortedKeys error:nil];
    return data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
}

// JSON string quoting works in TOML basic strings too, except for unescaped DEL.
static NSString *OFConfig(NSString *directory, BOOL write, BOOL codex) {
    if (![directory hasPrefix:@"/"] || directory.length<2 ||
        [directory rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location!=NSNotFound) return nil;
    NSArray *args=write ? @[@"mcp",@"--root",directory] : @[@"mcp",@"--root",directory,@"--read-only"];
    if (codex) return [NSString stringWithFormat:@"[mcp_servers.folio]\ncommand = \"%@\"\nargs = %@\n", OFCommand, OFJSON(args)];
    return OFJSON(@{@"mcpServers":@{@"folio":@{@"command":OFCommand,@"args":args}}});
}

@interface OFToolSetup : NSView
@property(nonatomic,strong) NSTextField *folderLabel, *feedback;
@property(nonatomic,strong) NSButton *allowWrite, *settingsButton, *folderButton;
@property(nonatomic,strong) NSPopUpButton *format;
@property(nonatomic,copy) NSString *directory;
#if OFFICER_PLUGIN_TEST
@property(nonatomic,strong) NSPasteboard *testBoard;
#endif
@end
@implementation OFToolSetup
- (instancetype)initWithFrame:(NSRect)frame {
    if (!(self=[super initWithFrame:frame])) return nil;
    NSBox *line=[[NSBox alloc]initWithFrame:NSMakeRect(0,193,460,4)];
    line.boxType=NSBoxSeparator;
    [self addSubview:line];
    NSTextField *title=OFLabel(@"AI 도구 연결",NSMakeRect(0,164,460,21),14);
    title.font=[NSFont boldSystemFontOfSize:14];
    [self addSubview:title];
    [self addSubview:OFLabel(@"작업 폴더를 고른 뒤 연결 설정을 복사해 AI 앱에 추가하세요.\n설정 복사만으로 문서가 전송되지는 않습니다.",NSMakeRect(0,126,458,35),12)];
    _folderButton=[NSButton buttonWithTitle:@"작업 폴더 선택…" target:self action:@selector(chooseFolder:)];
    _folderButton.frame=NSMakeRect(0,90,138,32);
    [self addSubview:_folderButton];
    _folderLabel=[NSTextField labelWithString:@"선택한 폴더 없음"];
    _folderLabel.frame=NSMakeRect(142,98,315,19);
    _folderLabel.lineBreakMode=NSLineBreakByTruncatingMiddle;
    [self addSubview:_folderLabel];
    _allowWrite=[NSButton checkboxWithTitle:@"새 파일 만들기 허용" target:self action:@selector(refresh:)];
    _allowWrite.frame=NSMakeRect(0,66,190,22);
    _allowWrite.state=NSControlStateValueOff;
    [self addSubview:_allowWrite];
    _format=[[NSPopUpButton alloc]initWithFrame:NSMakeRect(0,31,171,29) pullsDown:NO];
    [_format addItemsWithTitles:@[@"Codex (TOML)",@"MCP (JSON)"]];
    [_format setAccessibilityLabel:@"AI 연결 설정 형식"];
    _format.target=self;_format.action=@selector(refresh:);
    [self addSubview:_format];
    _settingsButton=[NSButton buttonWithTitle:@"연결 설정 복사" target:self action:@selector(copyConfiguration:)];
    _settingsButton.frame=NSMakeRect(175,29,143,33);
    [self addSubview:_settingsButton];
    _feedback=OFLabel(@"",NSMakeRect(0,0,458,24),11);
    [self addSubview:_feedback];
    [self refresh:nil];
    return self;
}
- (NSString *)configuration {
    return OFConfig(self.directory, self.allowWrite.state==NSControlStateValueOn,self.format.indexOfSelectedItem==0);
}
- (void)refresh:(id)sender {
    self.settingsButton.enabled=self.configuration.length>0;
    self.feedback.stringValue=self.allowWrite.state==NSControlStateValueOn
        ? @"읽기 및 새 파일 만들기 허용 · 기존 파일은 덮어쓸 수 없습니다."
        : @"읽기 전용 · 선택한 폴더와 하위 폴더의 파일을 읽을 수 있습니다.";
}
- (void)useFolder:(NSURL *)url {
    NSURL *root=url.URLByResolvingSymlinksInPath.URLByStandardizingPath;
    NSNumber *isDirectory=nil;
    if (!root.isFileURL || ![root getResourceValue:&isDirectory forKey:NSURLIsDirectoryKey error:nil] ||
        !isDirectory.boolValue || !OFConfig(root.path,NO,NO)) {
        self.directory=nil;self.settingsButton.enabled=NO;
        self.folderLabel.stringValue=@"선택한 폴더 없음";self.folderLabel.toolTip=nil;
        self.feedback.stringValue=@"이 Mac에서 사용할 수 있는 작업 폴더를 선택하세요.";
        return;
    }
    self.directory=root.path;
    self.folderLabel.stringValue=self.directory;
    self.folderLabel.toolTip=self.directory;
    [self refresh:nil];
}
- (void)chooseFolder:(id)sender {
    NSOpenPanel *panel=[NSOpenPanel openPanel];
    panel.canChooseDirectories=YES;panel.canChooseFiles=NO;panel.canCreateDirectories=NO;
    panel.allowsMultipleSelection=NO;panel.prompt=@"선택";
    if ([panel runModal]==NSModalResponseOK) [self useFolder:panel.URL];
}
- (void)copyConfiguration:(id)sender {
    NSString *text=self.configuration;
    if (!text.length) return;
#if OFFICER_PLUGIN_TEST
    NSPasteboard *board=self.testBoard;
#else
    NSPasteboard *board=NSPasteboard.generalPasteboard;
#endif
    [board clearContents];
    self.feedback.stringValue=[board setString:text forType:NSPasteboardTypeString]
        ? @"복사했습니다. 사용할 AI 앱의 MCP 서버 설정에 추가하세요."
        : @"복사하지 못했습니다. 디스크 이미지의 ‘AI 도구 연결’을 참고하세요.";
}
@end
