# The files of the public README from the pictures the two scripts made:
#   python tools/media/media.py <pictures.mjs folder> <story.mjs folder> <version>
import subprocess
import sys
from pathlib import Path
from PIL import Image

compare, story, version = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
here = Path(__file__).resolve().parent
media = here.parents[1] / "media"
media.mkdir(parents=True, exist_ok=True)
for name, source in {
    "talk": story / "brainstorm-talk.png", "decide": story / "decide.png", "brief": story / "brief.png",
    "team": story / "team-plan.png", "home": story / "home.png", "side-by-side": compare / "team-chat-light.png",
}.items():
    picture = Image.open(source).convert("RGB")
    to = media / f"conclavier-{name}-v{version}.jpg"
    picture.save(to, quality=90, optimize=True, progressive=True)
    print(to.name, picture.size, round(to.stat().st_size / 1000), "KB")
subprocess.run([sys.executable, str(here / "gif.py"), str(story), "story", "210"], check=True)
(media / f"conclavier-brainstorm-v{version}.gif").write_bytes((story / "story.gif").read_bytes())
icon = Image.open(here.parents[1] / "workspace" / "renderer" / "conclavier.ico")
icon.size = max(icon.ico.sizes())
icon.convert("RGBA").resize((256, 256), Image.LANCZOS).save(media / "conclavier-icon.png", optimize=True)
