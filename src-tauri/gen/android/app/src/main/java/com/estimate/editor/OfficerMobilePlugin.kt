package com.estimate.editor

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.os.Process
import android.print.*
import android.provider.OpenableColumns
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.result.ActivityResult
import androidx.core.content.IntentCompat
import app.tauri.annotation.*
import app.tauri.plugin.*
import java.io.File
import java.io.FileInputStream
import java.util.concurrent.Executors

// Rejections go through Folio's UI message catalog. Only messages drawn by
// Android itself need the request's language here.
@InvokeArg class SaveArgs {
    var uri: String? = null
    lateinit var name: String
    lateinit var cachePath: String
    var uiLanguage: String = "ko"
}
@InvokeArg class PdfPrintArgs {
    lateinit var cachePath: String
    var name: String = "Folio.pdf"
    var uiLanguage: String = "ko"
    var width: Int = 0
    var height: Int = 0
    var pages: Int = 0
}
@InvokeArg class LinkArgs { lateinit var href: String }
@InvokeArg class HtmlArgs {
    lateinit var html: String
    var width: Double = 210.0
    var height: Double = 297.0
    var uiLanguage: String = "ko"
}

private fun paperLabel(language: String) = if (language == "en") "Document" else "문서"

// Providers can put private URIs, filesystem paths or arbitrary text in exceptions.
// Only errors raised here may supply a specific message to the WebView.
internal class DocumentFailure(val notice: String) : Exception()
internal fun Exception.documentNotice(fallback: String) = (this as? DocumentFailure)?.notice ?: fallback

// Only merge requests still waiting for the editor. A share must never turn
// into a writable open when the same URI arrives in both kinds of intent.
internal class IncomingDocuments<T : Any> {
    data class Request<T>(val uri: T, val shared: Boolean)
    private val pending = linkedMapOf<T, Boolean>()

    @Synchronized fun add(uri: T, shared: Boolean): Boolean {
        val previous = pending[uri]
        if (previous == null && pending.size >= 64) return false
        pending[uri] = shared || previous == true
        return true
    }

    @Synchronized fun take(): Request<T>? {
        val uri = pending.keys.firstOrNull() ?: return null
        return Request(uri, pending.remove(uri) == true)
    }
}

/** Only picker and granted content intents authorize a document. No broad storage permission. */
@TauriPlugin
class OfficerMobilePlugin(private val activity: Activity) : Plugin(activity) {
    private val worker = Executors.newSingleThreadExecutor()
    private val pending = IncomingDocuments<Uri>()
    private var view: WebView? = null
    private var pickerBusy = false
    private var printBusy = false
    private val limit = 32L * 1024 * 1024

    // Uncaught command exceptions would otherwise be forwarded by Tauri.
    private inline fun Invoke.guard(fallback: String, action: () -> Unit) {
        try { action() } catch (e: Exception) { reject(e.documentNotice(fallback)) }
    }

    override fun load(webView: WebView) { view = webView; enqueue(activity.intent) }
    override fun onNewIntent(intent: Intent) { enqueue(intent) }
    private fun enqueue(intent: Intent) {
        val uri = when (intent.action) {
            Intent.ACTION_VIEW, Intent.ACTION_EDIT -> intent.data
            Intent.ACTION_SEND -> IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
                ?: intent.clipData?.takeIf { it.itemCount == 1 }?.getItemAt(0)?.uri
            else -> null
        } ?: return
        if (uri.scheme != "content" || !pending.add(uri, intent.action == Intent.ACTION_SEND)) return
        view?.post { view?.evaluateJavascript("window.dispatchEvent(new Event('officer:android-opened'))", null) }
    }
    private fun retain(uri: Uri, flags: Int) {
        try { activity.contentResolver.takePersistableUriPermission(uri, flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)) } catch (_: SecurityException) { /* transient provider grant */ }
    }
    private fun name(uri: Uri): String {
        activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
            if (it.moveToFirst() && !it.isNull(0)) return it.getString(0).substringAfterLast('/').substringAfterLast('\\')
        }
        throw DocumentFailure("문서 이름을 확인하지 못했습니다.")
    }
    private fun privateFile(path: String): File {
        val file = File(path).canonicalFile
        if (!file.path.startsWith(activity.cacheDir.canonicalPath + "/")) throw DocumentFailure("잘못된 임시 경로입니다.")
        return file
    }
    private fun read(invoke: Invoke, uri: Uri, shared: Boolean = false) = worker.execute {
        var cached: File? = null
        try {
            if (uri.scheme != "content") throw DocumentFailure("Android 문서 제공자의 파일만 사용할 수 있습니다.")
            val displayName = name(uri)
            // Shared streams may have no usable MIME or URI suffix. Reject a
            // non-document before reading bytes. Rust checks the actual payload.
            if (shared && mime(displayName) == "application/octet-stream") {
                throw DocumentFailure("공유한 파일은 Folio에서 열 수 있는 문서 형식이 아닙니다.")
            }
            cached = File.createTempFile("officer-open-", ".tmp", activity.cacheDir)
            activity.contentResolver.openInputStream(uri)?.use { input ->
                cached.outputStream().use { output ->
                    val buffer = ByteArray(65536); var total = 0L
                    while (true) {
                        val n = input.read(buffer); if (n < 0) break
                        total += n
                        if (total > limit) throw DocumentFailure("32 MB 이하의 문서만 지원합니다.")
                        output.write(buffer,0,n)
                    }
                }
            } ?: throw DocumentFailure("파일을 열 수 없습니다.")
            invoke.resolve(JSObject().put("uri",uri.toString()).put("name",displayName)
                .put("cachePath",cached.path).put("shared",shared))
        } catch (e: Exception) { cached?.delete(); invoke.reject(e.documentNotice("문서를 읽지 못했습니다.")) }
    }
    @Command fun takeOpened(invoke: Invoke) {
        val item = pending.take()
        if (item == null) invoke.resolve() else read(invoke, item.uri, item.shared)
    }
    @Command fun leave(invoke: Invoke) {
        invoke.resolve()
        // Only called once a document opened from an intent has passed the
        // editor's close checks. Finish Folio without backgrounding the caller.
        activity.runOnUiThread { activity.finish() }
    }
    @Command fun open(invoke: Invoke) {
        if (pickerBusy) { invoke.reject("파일 선택 창이 이미 열려 있습니다."); return }
        pickerBusy = true
        try { startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION), "opened") }
        catch (_: Exception) { pickerBusy=false; invoke.reject("파일 선택 창을 열지 못했습니다.") }
    }
    @ActivityCallback fun opened(invoke: Invoke, result: ActivityResult) {
        pickerBusy=false
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) { invoke.resolve(); return }
        invoke.guard("문서를 읽지 못했습니다.") {
            retain(uri,result.data!!.flags); read(invoke,uri)
        }
    }
    @Command fun save(invoke: Invoke) = invoke.guard("저장하지 못했습니다.") {
        val args = invoke.parseArgs(SaveArgs::class.java)
        val uri = args.uri?.let(Uri::parse)
        // VIEW/SEND providers (for example Telegram) commonly grant read only.
        // Reading a URI successfully does not authorize overwriting it.
        if (uri != null && activity.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED) {
            write(invoke,uri,args)
        } else chooseDestination(invoke,args,uri != null)
    }
    private fun chooseDestination(invoke: Invoke, args: SaveArgs, readOnly: Boolean = false) {
        if (pickerBusy) { invoke.reject("파일 선택 창이 이미 열려 있습니다."); return }
        pickerBusy=true
        try {
            if (readOnly) {
                val message = if (args.uiLanguage == "en") "No write access. Choose where to save a copy."
                    else "원본에 쓰기 권한이 없습니다. 편집한 파일을 저장할 위치를 선택해 주세요."
                Toast.makeText(activity, message, Toast.LENGTH_LONG).show()
            }
            startActivityForResult(invoke,Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(mime(args.name)).putExtra(Intent.EXTRA_TITLE,args.name)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION),"saved")
        }
        catch (_: Exception) { pickerBusy=false; invoke.reject("저장 창을 열지 못했습니다.") }
    }
    @ActivityCallback fun saved(invoke: Invoke, result: ActivityResult) {
        pickerBusy=false
        val uri=result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) { invoke.resolve(); return }
        invoke.guard("저장하지 못했습니다.") {
            retain(uri,result.data!!.flags)
            val args=invoke.parseArgs(SaveArgs::class.java)
            // The selected URI is a new destination even when reached from Save.
            args.uri=null
            write(invoke,uri,args)
        }
    }
    private fun write(invoke: Invoke, uri: Uri, args: SaveArgs) = worker.execute {
        var backup: File? = null; var writing = false
        try {
            if (uri.scheme != "content") throw DocumentFailure("Android 문서 제공자의 파일만 사용할 수 있습니다.")
            val source=privateFile(args.cachePath)
            if (source.length() > limit) throw DocumentFailure("32 MB 이하의 문서만 지원합니다.")
            val actual=name(uri)
            if (!actual.substringAfterLast('.',"").equals(args.name.substringAfterLast('.'),true)) {
                throw DocumentFailure("파일 확장자를 바꾸지 말고 저장해 주세요.")
            }
            if (args.uri != null) {
                backup=File.createTempFile("officer-backup-",".tmp",activity.cacheDir)
                activity.contentResolver.openInputStream(uri)?.use { input -> backup.outputStream().use { out ->
                    val buffer=ByteArray(65536); var total=0L
                    while(true) {
                        val n=input.read(buffer); if(n<0) break
                        total+=n
                        if(total>limit) throw DocumentFailure("원본을 보존할 수 없어 덮어쓰기를 중단했습니다. 다른 이름으로 저장해 주세요.")
                        out.write(buffer,0,n)
                    }
                } } ?: throw DocumentFailure("원본을 보존할 수 없어 덮어쓰기를 중단했습니다. 다른 이름으로 저장해 주세요.")
            }
            activity.contentResolver.openOutputStream(uri,"wt")?.use { output -> writing=true;source.inputStream().use { it.copyTo(output) };output.flush() }
                ?: throw DocumentFailure("쓰기 권한이 없습니다. 다른 이름으로 저장해 주세요.")
            backup?.delete()
            invoke.resolve(JSObject().put("path",uri.toString()).put("name",actual))
        } catch(e: Exception) {
            var restored = !writing
            if(writing && backup != null) try { activity.contentResolver.openOutputStream(uri,"wt")?.use { out -> backup.inputStream().use { it.copyTo(out) };out.flush();restored=true } } catch(_:Exception) {}
            if(restored) backup?.delete()
            if(e is SecurityException && !writing && args.uri != null) {
                // A provider can revoke a grant between the preflight and write.
                // Keep the staged bytes alive until this same invoke completes.
                activity.runOnUiThread { chooseDestination(invoke,args,true) }
                return@execute
            }
            invoke.reject(if(!restored) "저장이 실패했습니다. 원본 복구용 사본을 앱에 보존했습니다. 현재 문서를 다른 이름으로 저장해 주세요." else e.documentNotice("저장하지 못했습니다."))
        }
    }
    @Command fun openLink(invoke: Invoke) {
        try { val uri=Uri.parse(invoke.parseArgs(LinkArgs::class.java).href);require(uri.scheme in listOf("https","http","mailto"));activity.startActivity(Intent(Intent.ACTION_VIEW,uri));invoke.resolve() }
        catch(e:Exception){invoke.reject("이 링크를 열 앱을 찾지 못했습니다.")}
    }
    private fun pdfAttributes(args: PdfPrintArgs): PrintAttributes? {
        if (args.width <= 0 || args.height <= 0) return null
        val w = minOf(args.width, args.height)
        val h = maxOf(args.width, args.height)
        val sizes = listOf(
            PrintAttributes.MediaSize.ISO_A3, PrintAttributes.MediaSize.ISO_A4,
            PrintAttributes.MediaSize.ISO_A5, PrintAttributes.MediaSize.ISO_B5,
            PrintAttributes.MediaSize.NA_LETTER, PrintAttributes.MediaSize.NA_LEGAL
        )
        // Documents commonly round to whole PDF points. Keep Android's standard
        // size ID within one point so printers can match their paper trays.
        val standard = sizes.firstOrNull {
            kotlin.math.abs(it.widthMils - w) <= 14 && kotlin.math.abs(it.heightMils - h) <= 14
        }
        val size = when {
            standard == null -> PrintAttributes.MediaSize("officer-pdf", paperLabel(args.uiLanguage), args.width, args.height)
            args.width > args.height -> standard.asLandscape()
            else -> standard
        }
        return PrintAttributes.Builder().setMediaSize(size)
            .setMinMargins(PrintAttributes.Margins.NO_MARGINS).build()
    }
    @Command fun printPdf(invoke: Invoke) {
        if(printBusy){invoke.reject("인쇄 작업이 진행 중입니다.");return}
        var opened: FileInputStream? = null
        try {
            // Rust removes the staging path as soon as we acknowledge the job.
            // Keep only a descriptor, not a second full PDF on the UI heap.
            val args = invoke.parseArgs(PdfPrintArgs::class.java)
            val input = privateFile(args.cachePath).inputStream()
            opened = input
            printBusy=true
            val adapter=object:PrintDocumentAdapter(){
                override fun onLayout(old:PrintAttributes?,new:PrintAttributes?,cancel:CancellationSignal?,callback:LayoutResultCallback,extras:Bundle?){
                    if (cancel?.isCanceled == true) {
                        callback.onLayoutCancelled()
                        return
                    }
                    val info = PrintDocumentInfo.Builder(args.name)
                        .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                    if (args.pages > 0) info.setPageCount(args.pages)
                    callback.onLayoutFinished(info.build(), old != new)
                }
                override fun onWrite(pages:Array<out PageRange>,destination:ParcelFileDescriptor,cancel:CancellationSignal,callback:WriteResultCallback){
                    worker.execute {
                        try {
                            ParcelFileDescriptor.AutoCloseOutputStream(destination).use { output ->
                                // The spooler can request the PDF again after a preview.
                                input.channel.position(0)
                                val buffer = ByteArray(64 * 1024)
                                while (!cancel.isCanceled) {
                                    val n = input.read(buffer)
                                    if (n < 0) break
                                    output.write(buffer, 0, n)
                                }
                            }
                            if (cancel.isCanceled) callback.onWriteCancelled()
                            else callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
                        } catch (_: Exception) {
                            if (cancel.isCanceled) callback.onWriteCancelled()
                            else callback.onWriteFailed(if (args.uiLanguage == "en") "Could not write the print file." else "인쇄 파일을 쓰지 못했습니다.")
                        }
                    }
                }
                override fun onFinish() { runCatching { input.close() }; printBusy=false }
            }
            (activity.getSystemService(Activity.PRINT_SERVICE) as PrintManager)
                .print(args.name, adapter, pdfAttributes(args))
            invoke.resolveObject(true)
        }catch(e:Exception){runCatching { opened?.close() }; printBusy=false;invoke.reject(e.documentNotice("인쇄 창을 열지 못했습니다."))}
    }
    @Command fun printHtml(invoke: Invoke) {
        if(printBusy){invoke.reject("인쇄 작업이 진행 중입니다.");return}
        invoke.guard("인쇄 창을 열지 못했습니다.") {
            prepareHtml(invoke, invoke.parseArgs(HtmlArgs::class.java), WebView(activity))
        }
    }
    private fun prepareHtml(invoke: Invoke, args: HtmlArgs, printView: WebView) {
        printBusy=true
        var resolved=false
        fun fail(message:String="인쇄용 글꼴 또는 그림을 준비하지 못했습니다."){
            if(resolved)return
            resolved=true;printBusy=false
            runCatching { printView.destroy() }
            invoke.reject(message)
        }
        val client=object:WebViewClient(){
            override fun onPageFinished(v:WebView,url:String){
                v.evaluateJavascript("Promise.all([document.fonts.ready,...Array.from(document.images).map(i=>i.decode())]).then(()=>window.__officerPrintReady=true).catch(()=>window.__officerPrintFailed=true)",null)
                var tries=0
                fun check(){
                    if(resolved)return
                    v.evaluateJavascript("window.__officerPrintReady===true",{ready ->
                        if(resolved)return@evaluateJavascript
                        if(ready=="true"){
                            try{
                                val delegate=v.createPrintDocumentAdapter("Folio")
                                val adapter=object:PrintDocumentAdapter(){
                                    override fun onStart(){delegate.onStart()}
                                    override fun onLayout(o:PrintAttributes?,n:PrintAttributes?,c:CancellationSignal?,cb:LayoutResultCallback,e:Bundle?){delegate.onLayout(o,n,c,cb,e)}
                                    override fun onWrite(p:Array<out PageRange>,d:ParcelFileDescriptor,c:CancellationSignal,cb:WriteResultCallback){delegate.onWrite(p,d,c,cb)}
                                    override fun onFinish(){delegate.onFinish();v.destroy();printBusy=false}
                                }
                                val size=PrintAttributes.MediaSize("officer",paperLabel(args.uiLanguage),(args.width/25.4*1000).toInt(),(args.height/25.4*1000).toInt())
                                val attrs=PrintAttributes.Builder().setMediaSize(size).setMinMargins(PrintAttributes.Margins.NO_MARGINS).build()
                                (activity.getSystemService(Activity.PRINT_SERVICE) as PrintManager).print("Folio",adapter,attrs)
                                resolved=true;invoke.resolveObject(true)
                            }catch(_:Exception){fail("인쇄 창을 열지 못했습니다.")}
                        }else if(++tries>100)fail() else v.postDelayed({check()},100)
                    })
                }
                check()
            }
        }
        try {
            printView.settings.javaScriptEnabled=true
            printView.settings.allowFileAccess=false
            printView.settings.allowContentAccess=false
            printView.settings.blockNetworkLoads=true
            printView.webViewClient=client
            printView.postDelayed({if(!resolved)fail()},15000)
            printView.loadDataWithBaseURL("https://officer.invalid/",args.html,"text/html","UTF-8",null)
        } catch (_: Exception) { fail("인쇄 창을 열지 못했습니다.") }
    }
    private fun mime(name:String)=when(name.substringAfterLast('.').lowercase()){
        "pdf"->"application/pdf";"docx"->"application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "xlsx"->"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";"pptx"->"application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "hwp"->"application/vnd.hancom.hwp";"hwpx"->"application/vnd.hancom.hwpx"
        "xls"->"application/vnd.ms-excel";"ods"->"application/vnd.oasis.opendocument.spreadsheet"
        "html","htm"->"text/html";"txt"->"text/plain";"tsv"->"text/tab-separated-values"
        "md"->"text/markdown";"csv"->"text/csv";else->"application/octet-stream"
    }
}
