"""Start local control in idle mode with operator-provided configuration."""

import os
import re
import socket

from uvicorn import Config, Server

from silansia_ai.service.local_control import LocalMonitoring, control_app
from silansia_ai.service.exhibition_stack import ExhibitionStack
from silansia_ai.service.configuration import ROOT


def main(runtime_root=ROOT):
    token = os.environ.get("SILANSIA_AI_CONTROL_TOKEN", "")
    root = os.environ.get("SILANSIA_WEB_PRIVATE_ROOT")
    if os.environ.get("SILANSIA_AI_LOCAL_CONTROL") != "1" or not re.fullmatch(r"[a-f0-9]{64}", token) or not root:
        raise SystemExit("Pengendali lokal memerlukan pengaktifan eksplisit dan konfigurasi privat.")
    monitor = LocalMonitoring(root, root=runtime_root)
    stack = None
    php, web = os.environ.get("SILANSIA_STACK_PHP"), os.environ.get("SILANSIA_STACK_WEB")
    if php and web:
        stack = ExhibitionStack(php, web)

    def shutdown():
        server.should_exit = True

    config = Config(control_app(monitor, token, shutdown, stack.status if stack else None), host="127.0.0.1", port=8090,
                    proxy_headers=False, access_log=False, log_level="warning")
    server = Server(config)
    try:
        with socket.socket() as listener:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            listener.bind(("127.0.0.1", 8090))
            listener.listen()
            if stack:
                stack.start()
            server.run(sockets=[listener])
    finally:
        monitor.stop()
        if monitor.thread:
            monitor.thread.join(60)
        if stack:
            stack.shutdown()
        if not monitor.released:
            raise SystemExit("Cleanup monitoring belum terverifikasi.")


if __name__ == "__main__":
    main()
