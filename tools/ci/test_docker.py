"""Offline checks for the Dockerfile and the container entrypoint."""

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class DockerFiles(unittest.TestCase):
    def test_entrypoint_keeps_the_owner_of_an_existing_data_directory(self):
        entrypoint = (ROOT / "docker/entrypoint.sh").read_text(encoding="utf-8")
        self.assertIn('chown_if_root_owned "$DATA_DIR" "$TARGET_UID" "$TARGET_GID"', entrypoint)
        self.assertNotIn('chown "$TARGET_UID:$TARGET_GID" "$DATA_DIR"', entrypoint)
        # The target user must be able to use the directory before the server starts.
        self.assertIn('test -r "$1" && test -w "$1"', entrypoint)

    def test_image_does_not_hardcode_the_port(self):
        dockerfile = (ROOT / "Dockerfile").read_text(encoding="utf-8")
        self.assertIn('CMD ["/usr/local/bin/dashnzb", "healthcheck"]', dockerfile)
        self.assertNotIn('--port", "8080"', dockerfile)


if __name__ == "__main__":
    unittest.main()
