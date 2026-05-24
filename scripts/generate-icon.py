#!/usr/bin/env python3
"""Generate a PNG app icon from the SVG source for all platforms.

Requirements:
    pip install cairosvg

Usage:
    uv run scripts/generate-icon.py
"""

import subprocess
import sys
from pathlib import Path

ASSETS_DIR = Path(__file__).resolve().parent.parent / "assets"
SVG_FILE = ASSETS_DIR / "icon.svg"
SIZES = {
    "icon": 256,  # Primary app icon (256x256)
    "icon-512": 512,  # Store / high-res displays
}


def check_deps() -> bool:
    try:
        import cairosvg  # noqa: F401

        return True
    except ImportError:
        return False


def convert_with_cairosvg(svg_path: Path, png_path: Path, size: int) -> None:
    import cairosvg

    cairosvg.svg2png(
        url=str(svg_path),
        write_to=str(png_path),
        output_width=size,
        output_height=size,
    )
    print(f"  Created: {png_path.name} ({size}x{size})")


def convert_with_rsvg(svg_path: Path, png_path: Path, size: int) -> None:
    subprocess.run(
        ["rsvg-convert", "-w", str(size), "-h", str(size), "-o", str(png_path), str(svg_path)],
        check=True,
    )
    print(f"  Created: {png_path.name} ({size}x{size})")


def convert_with_inkscape(svg_path: Path, png_path: Path, size: int) -> None:
    subprocess.run(
        [
            "inkscape",
            "-w",
            str(size),
            "-h",
            str(size),
            "--export-filename",
            str(png_path),
            str(svg_path),
        ],
        check=True,
    )
    print(f"  Created: {png_path.name} ({size}x{size})")


def convert_with_pillow(svg_path: Path, png_path: Path, size: int) -> None:
    try:
        import base64
        import re
        import xml.etree.ElementTree as ET
        from io import BytesIO

        from PIL import Image
    except ImportError:
        print("  Pillow not available. Install: pip install Pillow")
        sys.exit(1)

    # Simple approach: render SVG via cairosvg if available, or fall back
    # Pillow can't natively render SVG, so this path requires another renderer
    print("  Pillow cannot render SVG directly. Install cairosvg.")
    sys.exit(1)


def main() -> None:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    if not SVG_FILE.exists():
        print(f"SVG source not found: {SVG_FILE}")
        sys.exit(1)

    # Try backends in order of preference
    if check_deps():
        converter = convert_with_cairosvg
    else:
        for name, converter_fn in [
            ("rsvg-convert (librsvg)", convert_with_rsvg),
            ("inkscape", convert_with_inkscape),
        ]:
            try:
                subprocess.run([name.split()[0], "--version"], capture_output=True, check=True)
                converter = converter_fn
                break
            except (FileNotFoundError, subprocess.CalledProcessError):
                pass
        else:
            print("No SVG-to-PNG converter found.")
            print("Install one of:")
            print("  pip install cairosvg")
            print("  apt install librsvg2-bin   (rsvg-convert)")
            print("  apt install inkscape")
            sys.exit(1)

    print(f"Generating icons from: {SVG_FILE}")
    for name, size in SIZES.items():
        png_path = ASSETS_DIR / f"{name}.png"
        converter(SVG_FILE, png_path, size)

    print("\nDone. Generated icons in assets/")


if __name__ == "__main__":
    main()
