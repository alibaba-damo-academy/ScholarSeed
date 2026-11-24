"""Retirement notice for the former Python product command."""

import sys


def main() -> int:
    print(
        "scholarseed-bridge has been retired. Run scholarseed-cli --help to discover "
        "available commands, or scholarseed-cli <capability> <operation> --help "
        "for the request format and an example.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    sys.exit(main())
