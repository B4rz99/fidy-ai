"""Published release transfers: slowness never fails, stalls resume, genuine failures stay visible."""
import contextlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.util import module_from_spec, spec_from_file_location
import io
import socketserver
from pathlib import Path
import threading
import unittest
from unittest.mock import patch

spec = spec_from_file_location('published', Path(__file__).with_name('verify-published.py'))
published = module_from_spec(spec)
spec.loader.exec_module(published)
BODY = bytes(range(256)) * 64


class LoopbackServer(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False

    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


class PublishedTransfer(unittest.TestCase):
    def setUp(self):
        self.requests = []
        self.behaviour = None
        test = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def do_GET(self):
                test.requests.append(dict(self.headers))
                with contextlib.suppress(OSError):
                    test.behaviour(self, len(test.requests))

            def log_message(self, *_arguments):
                pass

        self.server = LoopbackServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=self.server.serve_forever, kwargs={'poll_interval': .01})
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)
        self.url = f'http://127.0.0.1:{self.server.server_port}/asset'

    def fetch(self, limit=len(BODY)):
        with contextlib.redirect_stdout(io.StringIO()):
            return published.fetch(self.url, limit=limit)

    @staticmethod
    def send(handler, content, *, status=200, start=0):
        handler.send_response(status)
        handler.send_header('Content-Length', str(len(content)))
        if status == 206:
            handler.send_header('Content-Range', f'bytes {start}-{start + len(content) - 1}/{len(BODY)}')
        handler.end_headers()
        handler.wfile.write(content)
        handler.wfile.flush()

    @staticmethod
    def reading(read):
        """Pass each response's reads through read, which stands in for the network's pace."""
        native_open = published.OPENER.open

        def opened(request, timeout):
            response = native_open(request, timeout=timeout)
            native_read = response.read1
            response.read1 = lambda size: read(native_read, size)
            return response

        return patch.object(published.OPENER, 'open', side_effect=opened)

    def test_slow_transfer_that_keeps_progressing_completes(self):
        self.behaviour = lambda handler, _count: self.send(handler, BODY)
        clock = [0]

        def slowly(read, _size):
            clock[0] += published.IDLE_SECONDS - 1
            return read(len(BODY) // 10)

        with patch('time.monotonic', side_effect=lambda: clock[0]), self.reading(slowly):
            self.assertEqual(self.fetch(), BODY)
        self.assertGreater(clock[0], published.IDLE_SECONDS * published.STALLED_ATTEMPTS)
        self.assertEqual(len(self.requests), 1)

    def test_stalled_transfer_resumes_from_received_bytes(self):
        half = len(BODY) // 2

        def behaviour(handler, count):
            if count == 1:
                self.send(handler, BODY)
            else:
                start = int(handler.headers['Range'][6:-1])
                self.send(handler, BODY[start:], status=206, start=start)

        received = [0]

        def stalling(read, size):
            if len(self.requests) > 1:
                return read(size)
            if received[0] == half:
                raise TimeoutError('timed out')
            chunk = read(half - received[0])
            received[0] += len(chunk)
            return chunk

        self.behaviour = behaviour
        with self.reading(stalling):
            self.assertEqual(self.fetch(), BODY)
        self.assertEqual(len(self.requests), 2)
        self.assertEqual(self.requests[1].get('Range'), f'bytes={half}-')

    def test_mismatched_resumed_range_restarts_the_body(self):
        def behaviour(handler, count):
            if count == 1:
                handler.send_response(200)
                handler.send_header('Content-Length', str(len(BODY)))
                handler.end_headers()
                handler.wfile.write(BODY[:100])
                handler.wfile.flush()
                handler.close_connection = True
            elif count == 2:
                self.send(handler, BODY[50:], status=206, start=50)
            else:
                self.send(handler, BODY)

        self.behaviour = behaviour
        self.assertEqual(self.fetch(), BODY)
        self.assertEqual(len(self.requests), 3)
        self.assertNotIn('Range', self.requests[2])

    def test_resume_ignored_by_the_server_restarts_the_body(self):
        def behaviour(handler, count):
            if count == 1:
                handler.send_response(200)
                handler.send_header('Content-Length', str(len(BODY)))
                handler.end_headers()
                handler.wfile.write(BODY[:100])
                handler.wfile.flush()
                handler.close_connection = True
            else:
                self.send(handler, BODY)

        self.behaviour = behaviour
        self.assertEqual(self.fetch(), BODY)
        self.assertEqual(len(self.requests), 2)

    def test_transfer_without_progress_fails_visibly(self):
        with patch.object(published.OPENER, 'open', side_effect=TimeoutError('timed out')) as opened:
            with self.assertRaisesRegex(ValueError, 'made no progress'):
                self.fetch()
        self.assertEqual([call.kwargs['timeout'] for call in opened.call_args_list],
                         [published.IDLE_SECONDS] * published.STALLED_ATTEMPTS)

    def test_http_failure_is_not_retried(self):
        self.behaviour = lambda handler, _count: handler.send_error(404)
        with self.assertRaisesRegex(ValueError, 'HTTP 404'):
            self.fetch()
        self.assertEqual(len(self.requests), 1)

    def test_oversized_response_is_refused(self):
        self.behaviour = lambda handler, _count: self.send(handler, BODY)
        with self.assertRaisesRegex(ValueError, 'Oversized release response'):
            self.fetch(limit=len(BODY) - 1)

    def test_redirect_away_from_https_is_refused(self):
        def behaviour(handler, _count):
            handler.send_response(302)
            handler.send_header('Location', self.url + '?next')
            handler.send_header('Content-Length', '0')
            handler.end_headers()

        self.behaviour = behaviour
        with self.assertRaisesRegex(ValueError, 'left HTTPS'):
            self.fetch()


if __name__ == '__main__':
    unittest.main()
