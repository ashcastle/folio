"""Create private Calc inputs for Folio's opt-in import and save tests on Debian."""
import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import signal
import subprocess
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

import uno
from com.sun.star.connection import NoConnectException


def prop(name, value):
    item = uno.createUnoStruct("com.sun.star.beans.PropertyValue")
    item.Name, item.Value = name, value
    return item


@contextmanager
def calc():
    # Use a dedicated headless process and a new profile, never a user's open Calc.
    with TemporaryDirectory(prefix="folio-calc-") as directory:
        pipe = f"pipe,name=folio{uuid4().hex};urp;StarOffice.ComponentContext"
        child = subprocess.Popen([
            "soffice", "-env:UserInstallation=" + Path(directory).resolve().as_uri(),
            "--headless", "--norestore", "--nodefault", "--accept=" + pipe,
        ], start_new_session=True)
        try:
            ctx = uno.getComponentContext()
            resolver = ctx.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", ctx)
            deadline = time.monotonic() + 25
            while True:
                try:
                    remote = resolver.resolve("uno:" + pipe)
                    break
                except NoConnectException:
                    if child.poll() is not None or time.monotonic() > deadline:
                        raise RuntimeError("Failed to start an isolated LibreOffice profile")
                    time.sleep(0.1)
            app = remote.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", remote)
            try:
                yield app
            finally:
                app.terminate()
        finally:
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                # soffice can start a separate soffice.bin child.
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                    child.wait(timeout=5)
                except ProcessLookupError:
                    child.wait()
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()


def fmt(doc, pattern):
    locale = uno.createUnoStruct("com.sun.star.lang.Locale")
    locale.Language, locale.Country = "en", "US"
    key = doc.NumberFormats.queryKey(pattern, locale, True)
    return doc.NumberFormats.addNew(pattern, locale) if key == -1 else key


def make_ods(doc, out):
    sheet = doc.Sheets[0]
    cell = sheet.getCellRangeByName
    cell("A1:C2").setDataArray((("내용", "금액", "번호"), ("한글", 1234.5, "0012")))
    cell("B2").NumberFormat = fmt(doc, "#,##0.00")
    cell("C2").NumberFormat = fmt(doc, "@")
    doc.storeToURL((out / "ods/source.ods").as_uri(), (prop("FilterName", "calc8"),))

    cell("A1").CharWeight = 150.0
    cell("A1").CellBackColor = 0x215E85
    cell("B3").Value = 23.0
    cell("B4").Formula = "=SUM(B2:B3)"
    cell("C4").String = "=1+1"
    cell("D2").Value = 45678.0
    cell("D2").NumberFormat = fmt(doc, "YYYY-MM-DD")
    cell("D4").Value = 0.45
    cell("D4").NumberFormat = fmt(doc, "0.00%")
    cell("D4").CellBackColor = 0xFFFF00
    cell("E3").String = "두 줄\n자동 줄 바꿈"
    cell("E3").IsTextWrapped = True
    cell("A6:E6").merge(True)
    cell("A6").String = "합계"
    cell("B6").CellBackColor = 0xFFFF00
    sheet.Columns[3].Width = 3524
    sheet.Columns[4].Width = 7049
    sheet.Rows[2].Height = 947
    doc.calculateAll()
    doc.storeToURL((out / "formats/한국어_ODS_편집검증.ods").as_uri(), (prop("FilterName", "calc8"),))


def make_chart(doc, out):
    sheet = doc.Sheets[0]
    sheet.Name = "매출"
    data = sheet.getCellRangeByName("A1:B3")
    data.setDataArray((("구분", "금액"), ("봄", 210.0), ("여름", 340.0)))
    rect = uno.createUnoStruct("com.sun.star.awt.Rectangle")
    rect.X, rect.Y, rect.Width, rect.Height = 5500, 500, 12000, 6500
    sheet.Charts.addNewByName("매출 차트", rect, (data.RangeAddress,), True, True)
    doc.Sheets.insertNewByName("기록", 1)
    doc.Sheets[1].getCellRangeByName("A1:B1").setDataArray((("검증", "0012"),))
    doc.storeToURL((out / "chart.xlsx").as_uri(), (prop("FilterName", "Calc MS Excel 2007 XML"),))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="New directory for synthetic input files")
    out = parser.parse_args().out.absolute()
    out.mkdir(mode=0o700)
    (out / "ods").mkdir()
    (out / "formats").mkdir()
    with calc() as app:
        for create in make_ods, make_chart:
            doc = app.loadComponentFromURL("private:factory/scalc", "_blank", 0, (prop("Hidden", True),))
            try:
                create(doc, out)
            finally:
                doc.close(True)


if __name__ == "__main__":
    main()
