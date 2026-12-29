import sys
from pathlib import Path
from urllib.parse import urlparse
from PySide6.QtCore import QProcess, QSettings
from PySide6.QtWidgets import (QApplication, QWidget, QVBoxLayout, QHBoxLayout,
    QLabel, QPlainTextEdit, QComboBox, QLineEdit, QPushButton, QFileDialog,
    QProgressBar, QMessageBox, QCheckBox)

class Window(QWidget):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("Scribd Downloader")
        self.resize(760, 600)
        self.settings = QSettings("ScribdDownloader", "Desktop")
        layout = QVBoxLayout(self)
        layout.addWidget(QLabel("Scribd Downloader — one document URL per line"))
        self.urls = QPlainTextEdit()
        self.urls.setPlaceholderText("https://www.scribd.com/document/...")
        layout.addWidget(self.urls)
        paste = QPushButton("Paste from clipboard")
        paste.clicked.connect(lambda: self.urls.insertPlainText(QApplication.clipboard().text()))
        layout.addWidget(paste)
        self.format = QComboBox()
        self.format.addItems(["pdf", "docx", "txt", "all"])
        layout.addWidget(self.format)
        row = QHBoxLayout()
        self.folder = QLineEdit(self.settings.value("folder", str(Path.home() / "Downloads")))
        row.addWidget(self.folder)
        browse = QPushButton("Browse")
        browse.clicked.connect(self.browse)
        row.addWidget(browse)
        layout.addLayout(row)
        self.permission = QCheckBox("I have permission to download these documents.")
        layout.addWidget(self.permission)
        row = QHBoxLayout()
        self.start = QPushButton("Download")
        self.start.clicked.connect(self.download)
        self.cancel = QPushButton("Cancel")
        self.cancel.setEnabled(False)
        self.cancel.clicked.connect(self.stop)
        row.addWidget(self.start)
        row.addWidget(self.cancel)
        layout.addLayout(row)
        self.progress = QProgressBar()
        self.progress.setRange(0, 1)
        layout.addWidget(self.progress)
        self.log = QPlainTextEdit()
        self.log.setReadOnly(True)
        layout.addWidget(self.log)
        self.process = QProcess(self)
        self.process.setProcessChannelMode(QProcess.ProcessChannelMode.MergedChannels)
        self.process.readyReadStandardOutput.connect(self.read_output)
        self.process.finished.connect(self.finished)
        self.process.errorOccurred.connect(self.error)
        self.cancelled = False

    def browse(self):
        folder = QFileDialog.getExistingDirectory(self, "Download folder", self.folder.text())
        if folder:
            self.folder.setText(folder)

    def download(self):
        urls = self.urls.toPlainText().split()
        if not urls or not self.permission.isChecked():
            QMessageBox.warning(self, "Check input", "Enter URLs and confirm download permission.")
            return
        for url in urls:
            try:
                p = urlparse(url)
                host = p.hostname or ""
                valid = p.scheme in ("https", "http") and (host == "scribd.com" or host.endswith(".scribd.com"))
            except ValueError:
                valid = False
            if not valid:
                QMessageBox.warning(self, "Invalid URL", url)
                return
        if not self.folder.text().strip():
            QMessageBox.warning(self, "Folder", "Choose a download folder.")
            return
        folder = Path(self.folder.text()).expanduser().resolve()
        try:
            folder.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            QMessageBox.warning(self, "Folder error", str(exc))
            return
        self.settings.setValue("folder", str(folder))
        if getattr(sys, "frozen", False):
            program = str(Path(sys.executable).parent / "scribd-cli")
            args = []
        else:
            program = sys.executable
            args = [str(Path(__file__).resolve().parents[1] / "scribd-downloader.py")]
        args += urls + ["--format", self.format.currentText(), "-o", str(folder)]
        self.cancelled = False
        self.log.clear()
        self.start.setEnabled(False)
        self.cancel.setEnabled(True)
        self.progress.setRange(0, 0)
        self.process.start(program, args)

    def read_output(self):
        self.log.appendPlainText(bytes(self.process.readAllStandardOutput()).decode("utf-8", errors="replace").rstrip())

    def stop(self):
        self.cancelled = True
        self.process.kill()

    def reset(self):
        self.start.setEnabled(True)
        self.cancel.setEnabled(False)
        self.progress.setRange(0, 1)

    def error(self, error):
        self.log.appendPlainText(self.process.errorString())
        if self.process.state() == QProcess.ProcessState.NotRunning:
            self.reset()

    def finished(self, code, status):
        self.read_output()
        self.reset()
        success = not self.cancelled and code == 0 and status == QProcess.ExitStatus.NormalExit
        self.progress.setValue(int(success))
        self.log.appendPlainText("Cancelled" if self.cancelled else f"Process exited with code {code}")

    def closeEvent(self, event):
        if self.process.state() != QProcess.ProcessState.NotRunning:
            self.stop()
            self.process.waitForFinished(3000)
        event.accept()

if __name__ == "__main__":
    app = QApplication(sys.argv)
    window = Window()
    window.show()
    sys.exit(app.exec())
