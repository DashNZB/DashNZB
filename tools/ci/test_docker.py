"""Offline checks for the Dockerfile and the container scripts."""

import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class DockerFiles(unittest.TestCase):
    @unittest.skipIf(sys.platform == "win32", "needs sh and bash")
    def test_scripts_are_valid_shell(self):
        for shell, script in (("sh", "entrypoint.sh"), ("bash", "smoke-test.sh")):
            with self.subTest(script=script):
                result = subprocess.run(
                    [shell, "-n", ROOT / "docker" / script], capture_output=True, text=True
                )
                self.assertEqual(result.returncode, 0, result.stderr)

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
