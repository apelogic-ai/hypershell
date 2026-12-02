from pathlib import Path
import re
import unittest


MAIN = Path(__file__).parents[1] / "main.tf"


def resource_block(source: str, kind: str, name: str) -> str:
    start = source.index(f'resource "{kind}" "{name}" {{')
    depth = 0
    for index in range(source.index("{", start), len(source)):
        if source[index] == "{":
            depth += 1
        elif source[index] == "}":
            depth -= 1
            if depth == 0:
                return source[start : index + 1]
    raise AssertionError(f"unterminated {kind}.{name}")


def depends_on(block: str) -> set[str]:
    match = re.search(r"depends_on\s*=\s*\[([^\]]*)\]", block)
    return set(re.findall(r"[\w.]+", match.group(1))) if match else set()


class FunctionUrlOrderTests(unittest.TestCase):
    # Lambda refuses concurrent changes to one function with a 409, so the URL
    # and both public permissions must be applied one after another.
    def test_function_url_changes_are_serialized(self):
        source = MAIN.read_text(encoding="utf-8")

        self.assertIn(
            "aws_lambda_function_url.api",
            depends_on(resource_block(source, "aws_lambda_permission", "function_url")),
        )
        self.assertIn(
            "aws_lambda_permission.function_url",
            depends_on(
                resource_block(source, "aws_lambda_permission", "function_url_invoke")
            ),
        )

    def test_every_change_to_the_api_function_is_in_the_chain(self):
        source = MAIN.read_text(encoding="utf-8")
        chain = {
            ("aws_lambda_function_url", "api"),
            ("aws_lambda_permission", "function_url"),
            ("aws_lambda_permission", "function_url_invoke"),
        }
        writers = {
            (kind, name)
            for kind, name in re.findall(
                r'^resource\s+"(aws_lambda_(?:permission|function_url|function_event_invoke_config|alias|provisioned_concurrency_config))"\s+"([^"]+)"',
                source,
                re.MULTILINE,
            )
            if re.search(
                r"function_name\s*=\s*aws_lambda_function\.api\.",
                resource_block(source, kind, name),
            )
        }
        self.assertEqual(writers, chain)


if __name__ == "__main__":
    unittest.main()
