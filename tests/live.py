"""Smoke test for the installed package. Only a supplied sentence uses Codex quota."""
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import doctor

if __name__ == '__main__':
    if len(sys.argv) > 1:
        sys.argv.insert(1, '--translate')
    doctor.main()
