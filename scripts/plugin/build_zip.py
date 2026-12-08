"""Build the reproducible ChatGPT/Codex plugin ZIP from plugins/chatgpt-codex.

Validates the package against the published directory submission rules before
archiving. Entries are stored with a fixed timestamp so the same source bytes
produce the same archive on different hosts.
"""
import hashlib
import json
import re
import stat
import struct
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
SOURCE = ROOT / "plugins" / "chatgpt-codex"

SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)([-+][0-9A-Za-z.\-]+)?$")
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_\-]*$")
HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
CATEGORIES = {
    "Productivity", "Creativity", "Developer Tools", "Business & Operations",
    "Data & Analytics", "Communication", "Education & Research", "Security",
    "Finance", "Healthcare", "Travel", "Entertainment", "Other",
}


def fail(message):
    raise SystemExit(f"plugin package invalid: {message}")


def luminance(color):
    def channel(value):
        value = value / 255
        return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4

    r, g, b = (int(color[index:index + 2], 16) for index in (1, 3, 5))
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)


def contrast(foreground, background):
    lighter = max(luminance(foreground), luminance(background))
    darker = min(luminance(foreground), luminance(background))
    return (lighter + 0.05) / (darker + 0.05)


def check_url(value, field):
    if not isinstance(value, str) or not value.startswith("https://") or len(value) > 1024:
        fail(f"{field} must be an HTTPS URL of at most 1024 characters")


def png_dimensions(path):
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        fail(f"{path.name} is not a PNG file")
    return struct.unpack(">II", data[16:24])


def check_line(value, field, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit or "\n" in value:
        fail(f"{field} must be one non-empty line of at most {limit} characters")


def main():
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "dist" / "plugin"
    manifest_path = SOURCE / "plugin.json"
    mcp_path = SOURCE / "mcp.json"

    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        mcp = json.loads(mcp_path.read_text(encoding="utf-8"))
    except ValueError as error:
        fail(f"manifest JSON malformed: {error}")

    if not NAME.match(str(manifest.get("name", ""))) or len(manifest["name"]) > 64:
        fail("package name must start with an ASCII letter or digit, use only ASCII letters, digits, _ or -, and be at most 64 characters")
    if not SEMVER.match(str(manifest.get("version", ""))) or len(manifest["version"]) > 64:
        fail("version must be a semantic version of at most 64 characters")
    if not str(manifest.get("description", "")).strip():
        fail("description is required")

    openai = manifest.get("extensions", {}).get("com.openai", {})
    interface = openai.get("interface", {})
    check_line(interface.get("displayName"), "displayName", 30)
    check_line(interface.get("shortDescription"), "shortDescription", 30)
    long_description = interface.get("longDescription", "")
    if not isinstance(long_description, str) or not long_description.strip() or len(long_description) > 4000:
        fail("longDescription is required and must be at most 4000 characters")
    check_line(interface.get("developerName"), "developerName", 80)
    if interface.get("category") not in CATEGORIES:
        fail(f"category must be one of {sorted(CATEGORIES)}")

    capabilities = interface.get("capabilities", [])
    if len(capabilities) > 20:
        fail("at most 20 capabilities")
    for index, capability in enumerate(capabilities):
        check_line(capability, f"capabilities[{index}]", 120)

    prompts = interface.get("defaultPrompt", [])
    if isinstance(prompts, str):
        prompts = [prompts]
    if len(prompts) > 3:
        fail("at most 3 starter prompts")
    normalized = set()
    for index, prompt in enumerate(prompts):
        check_line(prompt, f"defaultPrompt[{index}]", 128)
        if "@" in prompt:
            fail(f"defaultPrompt[{index}] must not contain an MCP server @mention")
        key = " ".join(prompt.split()).lower()
        if key in normalized:
            fail("starter prompts must be unique")
        normalized.add(key)

    for field in ("websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"):
        check_url(interface.get(field), field)

    if not HEX_COLOR.match(str(interface.get("brandColor", ""))):
        fail("brandColor must be a six-digit hex color")
    if contrast(interface["brandColor"], "#ffffff") < 2:
        fail("brandColor must have at least 2:1 contrast against white")
    if not HEX_COLOR.match(str(interface.get("brandColorDark", ""))):
        fail("brandColorDark must be a six-digit hex color")
    if contrast(interface["brandColorDark"], "#212121") < 2:
        fail("brandColorDark must have at least 2:1 contrast against #212121")

    for field in ("composerIcon", "logo"):
        reference = interface.get(field)
        if not isinstance(reference, str) or not reference.startswith("./"):
            fail(f"{field} is required and must be a relative path")
        asset = SOURCE / reference[2:]
        if not asset.is_file():
            fail(f"{field} references a missing file: {reference}")
        if asset.suffix != ".png":
            fail(f"{field} must reference a .png, .jpg, .jpeg, .webp or .svg image")
        if asset.stat().st_size > 5 * 1024 * 1024:
            fail(f"{field} image must not exceed 5 MiB")
        width, height = png_dimensions(asset)
        if width != height:
            fail(f"{field} image must be square")
        if width < 48 or width > 4096:
            fail(f"{field} image dimensions must be between 48 and 4096 pixels")

    servers = mcp.get("mcpServers")
    if not isinstance(servers, dict) or len(servers) != 1:
        fail("mcp.json must declare exactly one MCP server")
    server = next(iter(servers.values()))
    if server.get("type") != "streamable-http":
        fail("the MCP server must use streamable-http transport")
    check_url(server.get("url"), "mcpServers server url")
    auth = server.get("extensions", {}).get("com.openai", {}).get("auth", {})
    if auth.get("type") != "oauth":
        fail("the MCP server must declare OAuth authentication")
    if "clientSecret" in json.dumps(mcp):
        fail("client secrets never belong in the package")
    if server.get("headers"):
        fail("public submission rejects nonempty server headers")

    if (SOURCE / "skills").exists():
        fail("the launch plugin is MCP-only; remove the skills directory")

    review = openai.get("review", {})
    cases = review.get("test_cases", {})
    positive = cases.get("positive", [])
    negative = cases.get("negative", [])
    if len(positive) != 5 or len(negative) != 3:
        fail("exactly five positive and three negative test cases are required")
    for index, case in enumerate(positive):
        for field in ("description", "prompt", "expected_behavior"):
            if not str(case.get(field, "")).strip():
                fail(f"positive test case {index + 1} requires {field}")
    for index, case in enumerate(negative):
        for field in ("description", "prompt", "expected_behavior"):
            if not str(case.get(field, "")).strip():
                fail(f"negative test case {index + 1} requires {field}")

    publication = openai.get("publication", {})
    if not str(publication.get("release_notes", "")).strip():
        fail("release notes are required")
    if publication.get("countries") != ["CO"]:
        fail("Fidy launches in Colombia only; countries must be exactly [\"CO\"]")

    entries = sorted(
        path for path in SOURCE.rglob("*") if path.is_file() and not path.name.startswith(".")
    )
    output.mkdir(parents=True, exist_ok=True)
    archive = output / "fidy-plugin.zip"
    with zipfile.ZipFile(archive, "w") as bundle:
        for path in entries:
            relative = path.relative_to(SOURCE).as_posix()
            entry = zipfile.ZipInfo(relative, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            entry.compress_type = zipfile.ZIP_STORED
            bundle.writestr(entry, path.read_bytes())
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    (output / "fidy-plugin.zip.sha256").write_text(f"{digest}  {archive.name}\n")
    print(json.dumps({"archive": str(archive), "sha256": digest, "entries": len(entries)}))


if __name__ == "__main__":
    main()
