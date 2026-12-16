"""POST bertanda tangan ke origin yang diizinkan oleh profil Gateway."""

import http.client
import json
import secrets
import socket
import ssl
from datetime import timezone
from email.utils import parsedate_to_datetime
from time import time
from urllib.parse import urlsplit

from .contract import ENDPOINTS, make_event, parse_utc, signed_headers, uuid_text


class LoopbackHTTPSConnection(http.client.HTTPSConnection):
    """Connect locally while verifying the normal SILANSIA vhost certificate."""

    def __init__(self, host, port=None, **kwargs):
        if host != "silansia.web.id" or port not in (None, 443):
            raise ValueError("Origin TLS tidak diizinkan untuk CPU VPS.")
        kwargs.setdefault("context", ssl.create_default_context())
        super().__init__(host, port, **kwargs)
        self._create_connection = self.connect_loopback

    @staticmethod
    def connect_loopback(address, timeout, source_address):
        return socket.create_connection(("127.0.0.1", address[1]), timeout, source_address)


class DeliveryError(RuntimeError):
    def __init__(self, code, *, retry=False, blocked=False, retry_after=None, http=None):
        super().__init__(code)
        self.code, self.retry, self.blocked = code, retry, blocked
        self.retry_after, self.http = retry_after, http


def retry_hint(value, now):
    if not value or len(value) > 80:
        return None
    if value.isascii() and value.isdecimal():
        return int(value)
    try:
        parsed = parsedate_to_datetime(value)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return max(0.0, parsed.timestamp() - now)
    except (ValueError, TypeError, OverflowError):
        return None


def validate_event(event, mapping):
    try:
        if len(event.body) > 8192:
            raise ValueError("Body melebihi kontrak.")
        payload = json.loads(event.body)
        expected = make_event(mapping, event.event_id, event.kind, parse_utc(event.occurred_at),
                              confidence=payload.get("confidence"), category=payload.get("category"))
        if expected != event:
            raise ValueError("Payload tidak cocok dengan scope.")
    except (ValueError, TypeError, ArithmeticError, AttributeError, RecursionError) as error:
        raise DeliveryError("invalid_local_payload", blocked=True) from error


class GatewayClient:
    def __init__(self, config, *, clock=time, nonce=lambda: secrets.token_hex(32),
                 connection=None):
        if not config.enabled:
            raise ValueError("Gateway belum diaktifkan.")
        self.config, self.clock, self.nonce = config, clock, nonce
        self.destination = urlsplit(config.base_url)
        self.connection = connection or (LoopbackHTTPSConnection if config.profile == "vps_cpu" else
                                         self.https if self.destination.scheme == "https" else http.client.HTTPConnection)

    @staticmethod
    def https(host, port, *, timeout):
        return http.client.HTTPSConnection(host, port, timeout=timeout, context=ssl.create_default_context())

    def send(self, event):
        validate_event(event, self.config.mapping)
        path = ENDPOINTS[event.kind]
        headers = signed_headers(self.config, path, event.body, str(int(self.clock())), self.nonce())
        try:
            connection = self.connection(self.destination.hostname, self.destination.port,
                                         timeout=self.config.connect_timeout_seconds)
            try:
                connection.connect()
                connection.sock.settimeout(self.config.read_timeout_seconds)
                connection.request("POST", path, body=event.body, headers=headers)
                with connection.getresponse() as response:
                    status = response.status
                    hint = response.getheader("Retry-After")
                    if 300 <= status < 400:
                        raise DeliveryError("redirect_rejected", blocked=True, http=status)
                    if status == 429 or 500 <= status <= 599:
                        raise DeliveryError("rate_limited" if status == 429 else "gateway_unavailable", retry=True,
                                            retry_after=retry_hint(hint, self.clock()), http=status)
                    if response.getheader("Content-Encoding") is not None:
                        raise DeliveryError("encoded_response", blocked=True, http=status)
                    raw = response.read(8193)
            finally:
                connection.close()
        except TimeoutError as error:
            raise DeliveryError("network_timeout", retry=True) from error
        except (OSError, http.client.HTTPException) as error:
            raise DeliveryError("network_failure", retry=True) from error

        try:
            decoded = json.loads(raw) if len(raw) <= 8192 else None
        except (ValueError, RecursionError):
            decoded = None
        payload = decoded if isinstance(decoded, dict) else {}
        if status in (200, 201):
            try:
                if payload.get("accepted") is not True or payload.get("duplicate") is not (status == 200):
                    raise ValueError("Acknowledgment tidak valid.")
                return uuid_text(payload.get("detection_id")), status
            except (ValueError, TypeError) as error:
                raise DeliveryError("invalid_acknowledgment", retry=True, http=status) from error
        error = payload.get("error")
        if status == 409 and isinstance(error, dict) and error.get("code") == "camera_state_changed":
            code = "camera_state_changed"
        else:
            code = {401: "unauthenticated_source", 403: "source_scope_denied", 409: "event_conflict",
                    422: "invalid_event", 400: "invalid_request"}.get(status, "unexpected_http_status")
        raise DeliveryError(code, blocked=status in (401, 403) or code == "camera_state_changed", http=status)
