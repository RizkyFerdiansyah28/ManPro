"""Own the localhost PHP server and cooperative application workers."""

import os
import subprocess
from pathlib import Path
from threading import Event, Thread


class ExhibitionStack:
    def __init__(self, php, web):
        self.php, self.web = Path(php).resolve(strict=True), Path(web).resolve(strict=True)
        if self.php.name.lower() not in {"php.exe", "php"} or not (self.web / "artisan").is_file():
            raise ValueError("Instalasi PHP atau web tidak valid.")
        self.server = None
        self.workers = {}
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
        if os.environ.get("SILANSIA_NORMALIZE_VIDEO") == "true":
            self.start_worker("queue", 2, "queue:work", "camera_video", "--queue=camera-video",
                              "--once", "--sleep=0", "--timeout=175", "--quiet")
        if os.environ.get("SILANSIA_STACK_NOTIFICATIONS") == "1":
            self.start_worker("notifications", 2, "queue:work", "database", "--queue=notifications",
                              "--once", "--sleep=0", "--tries=3", "--timeout=20", "--quiet")
        if os.environ.get("SILANSIA_STACK_SCANNER") == "1":
            self.start_worker("scanner", 4, "silansia:academic-proof-scan")

    def start_worker(self, name, interval, *command):
        worker = Thread(target=self.work, args=(interval, command), name=f"silansia-{name}")
        self.workers[name] = worker
        worker.start()

    def work(self, interval, command):
        while not self.finish.is_set() and self.server.poll() is None:
            if self.launch("artisan", *command, "--no-interaction").wait() != 0:
                return
            self.finish.wait(interval)

    def status(self):
        return {"owner_pid": os.getpid(), "php": self.server is not None and self.server.poll() is None,
                **{name: worker.is_alive() for name, worker in self.workers.items()}}

    def shutdown(self):
        self.finish.set()
        for worker in self.workers.values():
            worker.join()
        if self.server and self.server.poll() is None:
            self.server.terminate()
            self.server.wait(timeout=10)
