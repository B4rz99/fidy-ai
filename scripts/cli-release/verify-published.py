"""Download an immutable CLI release and verify its platform executable in isolated CI."""
import argparse
import hashlib
import http.client
import json
import os
import re
from pathlib import Path
import tempfile
import urllib.error
import urllib.request

from importlib.util import module_from_spec, spec_from_file_location

ROOT = Path(__file__).resolve().parent
spec = spec_from_file_location('packaged', ROOT / 'verify-packaged.py')
packaged = module_from_spec(spec)
spec.loader.exec_module(packaged)
REPOSITORY = 'B4rz99/fidy-ai'
API = f'https://api.github.com/repos/{REPOSITORY}/'
IDLE_SECONDS = 30
STALLED_ATTEMPTS = 3
MAX_METADATA = 1024 * 1024


class HttpsOnlyRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, url):
        packaged.require(url.startswith('https://'), 'Release redirect left HTTPS')
        return super().redirect_request(request, response, code, message, headers, url)


OPENER = urllib.request.build_opener(HttpsOnlyRedirects)


def fetch(url, *, limit, headers=None, token=None):
    body = bytearray()
    stalled = 0
    while True:
        request = urllib.request.Request(url, headers=dict(headers or {}))
        if body:
            request.add_header('Range', f'bytes={len(body)}-')
        if token:
            request.add_unredirected_header('Authorization', f'Bearer {token}')
        progressed = False
        try:
            with OPENER.open(request, timeout=IDLE_SECONDS) as response:
                if body and response.status == 200:
                    body.clear()
                elif body and not response.headers.get('Content-Range', '').startswith(f'bytes {len(body)}-'):
                    body.clear()
                    raise http.client.HTTPException('Unexpected resumed range')
                while chunk := response.read1(65536):
                    body.extend(chunk)
                    progressed = True
                    packaged.require(len(body) <= limit, 'Oversized release response')
                if response.length:
                    raise http.client.IncompleteRead(b'', response.length)
            return bytes(body)
        except urllib.error.HTTPError as error:
            error.close()
            raise ValueError(f'Release lookup/download failed: HTTP {error.code}') from None
        except (OSError, http.client.HTTPException) as error:
            stalled = 0 if progressed else stalled + 1
            packaged.require(stalled < STALLED_ATTEMPTS,
                             f'Release lookup/download made no progress: {type(error).__name__}')
            print(f'Resuming a stalled release transfer at byte {len(body)}.', flush=True)


def api(path):
    return json.loads(fetch(API + path, limit=MAX_METADATA, token=os.environ.get('GH_TOKEN'),
                            headers={'Accept': 'application/vnd.github+json',
                                     'X-GitHub-Api-Version': '2022-11-28'}))


def verify(tag=None, *, credentials=False):
    release = api(f'releases/tags/{tag}' if tag else 'releases/latest')
    tag = release['tag_name']
    packaged.require(re.fullmatch(r'cli-v[0-9]+\.[0-9]+\.[0-9]+', tag) is not None,
                     'Unexpected release tag')
    packaged.require(release.get('immutable') is True and not release['draft']
                     and not release['prerelease'], 'Release is not immutable and stable')
    target = packaged.TARGETS.get((packaged.platform.system(), packaged.platform.machine()))
    packaged.require(target is not None, 'Unsupported release platform')
    names = ['cli-release.json', f'fidy-{target}.zip', f'fidy-{target}.zip.sha256']
    with tempfile.TemporaryDirectory(prefix='fidy-release-') as temporary:
        directory = Path(temporary)
        for name in names:
            asset = next((value for value in release['assets'] if value['name'] == name), None)
            packaged.require(asset is not None, 'Missing immutable release asset')
            url = f'https://github.com/{REPOSITORY}/releases/download/{tag}/{name}'
            packaged.require(asset.get('browser_download_url') == url, 'Unexpected release asset location')
            content = fetch(url, limit=asset['size'])
            packaged.require(len(content) == asset['size'], 'Truncated release asset')
            expected = 'sha256:' + hashlib.sha256(content).hexdigest()
            packaged.require(asset.get('digest') == expected, 'GitHub asset digest mismatch')
            (directory / name).write_bytes(content)
        manifest_path = directory / 'cli-release.json'
        packaged.require(manifest_path.stat().st_size <= 16384, 'Oversized release manifest')
        manifest = json.loads(manifest_path.read_text())
        revision = manifest.get('gitRevision', '')
        packaged.require(re.fullmatch(r'[a-f0-9]{40}', revision) is not None,
                         'Invalid source revision')
        packaged.require(manifest.get('version') == tag[5:], 'Manifest version mismatch')
        reference = api(f'git/ref/tags/{tag}')['object']
        if reference['type'] == 'tag':
            reference = api(f'git/tags/{reference["sha"]}')['object']
        packaged.require(reference['type'] == 'commit' and reference['sha'] == revision,
                         'Release tag does not match recorded source')
        packaged.verify(directory, version=manifest['version'], credential_check=credentials)
        print(f'Immutable published release verified: {tag}, source {revision}.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--tag')
    parser.add_argument('--credentials', action='store_true')
    arguments = parser.parse_args()
    packaged.require(arguments.tag is None or re.fullmatch(r'cli-v[0-9]+\.[0-9]+\.[0-9]+', arguments.tag),
                     'Invalid release selection')
    verify(arguments.tag, credentials=arguments.credentials)
