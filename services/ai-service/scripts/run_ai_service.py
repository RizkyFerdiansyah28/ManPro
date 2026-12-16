"""Jalankan layanan baca AI-5 di loopback."""

import json
import sys
from datetime import datetime, timezone

from pydantic import ValidationError
from uvicorn import Server

from silansia_ai.service.api import server_config
from silansia_ai.service.application import Service
from silansia_ai.service.configuration import configure


def main(argv=None):
    arguments = list(sys.argv[1:] if argv is None else argv)
    validate_only = bool(arguments and arguments[0] == "--check-config")
    if validate_only:
        arguments.pop(0)
    try:
        settings = configure(arguments)
        service = Service(settings)
    except (ValueError, OSError) as error:
        issues = error.errors(include_input=False, include_context=False) if isinstance(error, ValidationError) else []
        fields = [".".join(map(str, item["loc"])) for item in issues if item["loc"] and item["type"] != "extra_forbidden"]
        report = {"timestamp": datetime.now(timezone.utc).isoformat(), "level": "ERROR",
                  "event": "configuration_invalid", "fields": fields}
        for item in issues:
            if item["type"] in {"multi_source_inference_unsupported", "source_list_gateway_unsupported"}:
                report["reason"] = item["type"]
                break
        print(json.dumps(report), flush=True)
        return 2
    if validate_only:
        print(json.dumps({"configuration_valid": True, "event_mode": settings.event_mode}))
        return 0

    server = Server(server_config(service))
    try:
        server.run()
    except KeyboardInterrupt:
        pass
    return int(not server.started or service.shutdown_timed_out or service.delivery_shutdown_timed_out
               or service.resource_result == "cleanup_failed")


if __name__ == "__main__":
    raise SystemExit(main())
