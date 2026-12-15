"""Own the local PHP server and one cooperative, dedicated conversion worker."""

import os
import subprocess
from pathlib import Path
from threading import Event, Thread


class ExhibitionStack:
    def __init__(self, php, web):
        self.php, self.web = Path(php).resolve(strict=True), Path(web).resolve(strict=True)
        if self.php.name.lower() not in {"php.exe", "php"} or not (self.web / "artisan").is_file():
            raise ValueError("Instalasi PHP atau web tidak valid.")
        self.server = self.job = self.worker = None
        self.finish = Event()

    def launch(self, *args, cwd=None):
        # The process handles are owned directly by this invocation.
        web_environment = {key: value for key, value in os.environ.items() if not key.startswith("SILANSIA_AI_GATEWAY_SOURCE_LOCAL_")}
        return subprocess.Popen([str(self.php), *args], cwd=cwd or self.web, env=web_environment,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

    def start(self):
        router = self.web / "vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php"
        self.server = self.launch("-d", "upload_max_filesize=100M", "-d", "post_max_size=104M", "-S", "127.0.0.1:8000",
                                  "-t", str(self.web / "public"), str(router), cwd=self.web / "public")
        if os.environ.get("SILANSIA_NORMALIZE_VIDEO") != "true":
            return
        self.worker = Thread(target=self.queue, name="silansia-video-queue")
        self.worker.start()

    def queue(self):
        while not self.finish.is_set() and self.server.poll() is None:
            self.job = self.launch("artisan", "queue:work", "camera_video", "--queue=camera-video", "--once", "--sleep=0",
                                   "--timeout=175", "--no-interaction", "--quiet")
            if self.job.wait() != 0:
                self.finish.set()
            self.finish.wait(2)

    def status(self):
        return {"owner_pid": os.getpid(), "php": self.server is not None and self.server.poll() is None,
                "queue": self.worker is not None and self.worker.is_alive(), "queue_job": bool(self.job and self.job.poll() is None)}

    def shutdown(self):
        self.finish.set()
        if self.worker:
            self.worker.join()
        if self.server and self.server.poll() is None:
            self.server.terminate()
            self.server.wait(timeout=10)
