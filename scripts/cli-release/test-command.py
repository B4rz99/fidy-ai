"""Exercise native output bounds, read cancellation and begun publication settlement."""
import itertools
import math
from pathlib import Path
import select
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import os
from command import run_owned


class CommandTests(unittest.TestCase):
    def test_overflow_stops_a_read_that_refuses_term(self):
        with tempfile.TemporaryDirectory() as directory:
            survived = Path(directory) / 'survived'
            with patch('command.time.monotonic', side_effect=itertools.count()):
                with self.assertRaisesRegex(RuntimeError, 'bound exceeded'):
                    run_owned([sys.executable, '-c',
                               'import pathlib,signal,sys,time;signal.signal(signal.SIGTERM,signal.SIG_IGN);'
                               'sys.stdout.write("x"*131072);sys.stdout.flush();time.sleep(30);'
                               'pathlib.Path(sys.argv[1]).touch()', str(survived)],
                              timeout=math.inf, max_output=1024)
            self.assertFalse(survived.exists())

    @unittest.skipUnless(sys.platform != 'win32', 'Owned POSIX process-group behavior')
    def test_escalation_stops_descendant_work_as_well_as_parent(self):
        import fcntl
        with tempfile.TemporaryDirectory() as directory:
            held = Path(directory) / 'held'
            descendant = ('import fcntl,signal,sys,time;signal.signal(signal.SIGTERM,signal.SIG_IGN);'
                          'held=open(sys.argv[1],"w");fcntl.flock(held,fcntl.LOCK_EX);'
                          'print("ready",flush=True);time.sleep(30);held.write("survived");held.flush()')
            parent = ('import subprocess,sys,time;'
                      'child=subprocess.Popen([sys.executable,"-c",sys.argv[1],sys.argv[2]],'
                      'stdout=subprocess.PIPE);child.stdout.readline();'
                      'sys.stdout.write("x"*131072);sys.stdout.flush();time.sleep(30)')
            with patch('command.time.monotonic', side_effect=itertools.count()):
                with self.assertRaisesRegex(RuntimeError, 'bound exceeded'):
                    run_owned([sys.executable, '-c', parent, descendant, str(held)],
                              timeout=math.inf, max_output=1024)
            with held.open() as released:
                fcntl.flock(released, fcntl.LOCK_SH)
                self.assertEqual(released.read(), '')

    def test_read_deadline_reaps_owned_process_without_waiting_out_escalation(self):
        with patch('command.time.monotonic', return_value=0):
            with self.assertRaisesRegex(RuntimeError, 'bound exceeded'):
                run_owned([sys.executable, '-c', 'import time;time.sleep(30)'], timeout=0)

    @unittest.skipUnless(sys.platform != 'win32', 'Owned POSIX process-group behavior')
    def test_reaped_group_permission_refusal_still_reaps_the_owned_child(self):
        native_killpg = os.killpg

        def probe_permission(pid, value):
            if value == 0:
                raise PermissionError('reaped session group')
            return native_killpg(pid, value)

        with patch('command.os.killpg', side_effect=probe_permission):
            with self.assertRaisesRegex(RuntimeError, 'bound exceeded'):
                run_owned([sys.executable, '-c', 'import time;time.sleep(30)'], timeout=0)

    def test_begun_write_settles_after_deadline_and_overflow(self):
        with tempfile.TemporaryDirectory() as directory, \
                socket.create_server(('127.0.0.1', 0)) as listener:
            marker = Path(directory) / 'committed'
            writing = []

            def next_poll(_seconds):
                if writing:
                    writing.pop().close()
                elif select.select([listener], [], [], .01)[0]:
                    writing.append(listener.accept()[0])

            with patch('command.time.sleep', side_effect=next_poll):
                with self.assertRaisesRegex(RuntimeError, 'bound exceeded'):
                    run_owned([sys.executable, '-c',
                               'import pathlib,socket,sys;sys.stdout.write("x"*196608);sys.stdout.flush();'
                               'socket.create_connection(("127.0.0.1",int(sys.argv[2]))).recv(1);'
                               'pathlib.Path(sys.argv[1]).write_text("settled")',
                               str(marker), str(listener.getsockname()[1])],
                              writes=True, timeout=0, max_output=1024)
            self.assertEqual(marker.read_text(), 'settled')

    def test_retains_bounded_http404_evidence_for_reconciliation(self):
        with self.assertRaises(subprocess.CalledProcessError) as raised:
            run_owned([sys.executable, '-c',
                       'import sys;print("HTTP 404",file=sys.stderr);sys.exit(1)'])
        self.assertEqual(raised.exception.stderr, 'HTTP 404\n')


if __name__ == '__main__':
    unittest.main()
