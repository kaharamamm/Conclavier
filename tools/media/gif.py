# The GIF of the public README from the frames story.mjs or pictures.mjs made (needs ffmpeg):
#   python tools/media/gif.py <pictures folder> [name] [milliseconds a frame]
import subprocess
import sys
from pathlib import Path

folder = Path(sys.argv[1])
name = sys.argv[2] if len(sys.argv) > 2 else "team-chat"
each = int(sys.argv[3]) if len(sys.argv) > 3 else 110
to = folder / f"{name}.gif"
# One palette for all the frames, so that nothing flickers and each AI keeps its colour.
subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", f"1000/{each}", "-i", str(folder / "frames" / "%03d.png"),
    "-vf", "scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=256:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle",
    "-loop", "0", str(to)], check=True)
print("gif", round(to.stat().st_size / 1e6, 2), "MB")
