"""Append one full CelesTrak active TLE snapshot per UTC day."""
import datetime as dt
import gzip
import json
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent / "archive"
URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP=active&FORMAT=tle"


def archive():
    ROOT.mkdir(exist_ok=True)
    index = ROOT / "index.json"
    entries = json.loads(index.read_text()) if index.exists() else []
    now = dt.datetime.now(dt.timezone.utc)
    filename = f"{now.date()}.tle.gz"
    if any(entry["file"] == filename for entry in entries):
        return
    with urlopen(URL, timeout=90) as response:
        data = response.read()
    lines = [line.strip() for line in data.splitlines() if line.strip()]
    if not lines or len(lines) % 3:
        raise ValueError("Incomplete named TLE catalog")
    for i in range(0, len(lines), 3):
        a, b = lines[i+1:i+3]
        if (len(a) < 69 or len(b) < 69 or not a.startswith(b"1 ")
                or not b.startswith(b"2 ") or a[2:7] != b[2:7]):
            raise ValueError(f"Invalid TLE pair at line {i+2}")
    (ROOT / filename).write_bytes(gzip.compress(data, mtime=0))
    entries.append({"time": now.isoformat(timespec="seconds"), "file": filename})
    temporary = index.with_suffix(".tmp")
    temporary.write_text(json.dumps(entries, indent=2) + "\n")
    temporary.replace(index)


if __name__ == "__main__":
    archive()
