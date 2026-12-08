from pathlib import Path
import re
import unittest


DEPLOY = Path(__file__).parents[2]
# The newest AWS provider release every deploy module allows until upstream signing keys are rotated.
AWS_CAP = (6, 75, 0)


def version(text: str) -> tuple[int, ...]:
    return tuple(int(part) for part in text.split("."))


def aws_constraints() -> dict[str, str]:
    found = {}
    for path in sorted(DEPLOY.rglob("*.tf")):
        if ".terraform" in path.parts or "tests" in path.parts:
            continue
        source = path.read_text()
        for block in re.finditer(r"aws\s*=\s*\{(?P<body>[^}]*)\}", source):
            body = block.group("body")
            if re.search(r'source\s*=\s*"hashicorp/aws"', body):
                match = re.search(r'version\s*=\s*"(?P<version>[^"]*)"', body)
                found[str(path.relative_to(DEPLOY))] = match.group("version") if match else ""
    return found


def allows_above_cap(constraint: str) -> bool:
    # A constraint stays at or below the cap only with an explicit "<= X" or "< X" upper bound inside it.
    uppers = []
    for part in (piece.strip() for piece in constraint.split(",")):
        match = re.fullmatch(r"(<=|<)\s*(\d+(?:\.\d+)*)", part)
        if match:
            bound = version(match.group(2))
            uppers.append(bound <= AWS_CAP if match.group(1) == "<=" else bound <= AWS_CAP + (1,))
    return not uppers or not all(uppers)


class ProviderCapTests(unittest.TestCase):
    def test_every_deploy_module_declares_the_aws_provider(self):
        constraints = aws_constraints()
        self.assertGreaterEqual(len(constraints), 6, constraints)
        self.assertTrue(all(constraints.values()), constraints)

    def test_no_deploy_module_allows_aws_above_the_cap(self):
        above = {path: c for path, c in aws_constraints().items() if allows_above_cap(c)}
        self.assertEqual(above, {})

    def test_the_cap_check_refuses_open_ranges(self):
        for constraint in (">= 6.74.0, < 7.0.0", "~> 6.0", ">= 6.0", "<= 6.76.0", "< 6.75.1"):
            self.assertTrue(allows_above_cap(constraint), constraint)
        for constraint in (">= 6.74.0, <= 6.75.0", ">= 6.0, <= 6.75.0", "< 6.75.0"):
            self.assertFalse(allows_above_cap(constraint), constraint)


if __name__ == "__main__":
    unittest.main()
