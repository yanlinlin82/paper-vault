#!/bin/sh
# Create minimal isolated test data for e2e tests.
# Usage: seed-data.sh <target_dir>
set -e

TARGET="${1:?Usage: seed-data.sh <target_dir>}"

# Single test paper
PAPER_DIR="$TARGET/papers/test2024example"
mkdir -p "$PAPER_DIR/files"

cat > "$PAPER_DIR/meta.bib" << 'BIB'
@article{test2024example,
  author = {Test, Alice and Example, Bob},
  title = {An Example Paper for End-to-End Testing},
  journal = {Journal of Testing},
  year = {2024},
  doi = {10.0000/example}
}
BIB

cat > "$PAPER_DIR/meta.json" << 'JSON'
{
  "added_at": "2024-06-01T10:00:00",
  "last_read_at": "2024-06-15T14:30:00",
  "star": ""
}
JSON

# Empty labels file
echo '{"labels": [], "paper_labels": {}}' > "$TARGET/labels.json"

echo "Seeded test data in $TARGET"
ls -la "$TARGET/papers/test2024example/"
