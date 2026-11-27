"""Regression tests for P2 Wave 2E R-M12 cleanup."""
import ast
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parent.parent


def _extract_all(tree):
    exports = set()
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == '__all__' and isinstance(node.value, (ast.List, ast.Tuple)):
                    for element in node.value.elts:
                        if isinstance(element, ast.Constant) and isinstance(element.value, str):
                            exports.add(element.value)
    return exports


def _find_dead_imports(path):
    tree = ast.parse(path.read_text(encoding='utf-8'), str(path))
    exports = _extract_all(tree)
    dead = []

    def check_scope(node, scope_name, allowed_exports):
        imports = []

        def collect_imports(stmts):
            for stmt in stmts:
                if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    continue
                if isinstance(stmt, ast.Import):
                    for alias in stmt.names:
                        imports.append((stmt.lineno, alias.asname or alias.name.split('.')[0], f'import {alias.name}'))
                elif isinstance(stmt, ast.ImportFrom) and stmt.module != '__future__':
                    for alias in stmt.names:
                        if alias.name != '*':
                            dots = '.' * stmt.level
                            imports.append((
                                stmt.lineno,
                                alias.asname or alias.name,
                                f'from {dots}{stmt.module or ""} import {alias.name}',
                            ))
                for child in ast.iter_child_nodes(stmt):
                    if isinstance(child, ast.stmt) and not isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                        collect_imports([child])

        collect_imports(node.body)
        used = {item.id for item in ast.walk(node) if isinstance(item, ast.Name) and isinstance(item.ctx, ast.Load)}
        for lineno, name, desc in imports:
            if name not in used and name not in allowed_exports:
                dead.append(f'{path.relative_to(ROOT)}:{lineno} [{scope_name}] {name} ({desc})')
        for child in ast.walk(node):
            if child is not node and isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                check_scope(child, f'{scope_name}.{child.name}', set())

    check_scope(tree, '<module>', exports)
    return dead


def _count_lazy_module_calls(path):
    tree = ast.parse(path.read_text(encoding='utf-8'), str(path))
    return sum(
        1 for node in ast.walk(tree)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ('_s', '_u')
    )


class P2Wave2ECleanupTests(unittest.TestCase):
    def test_zero_dead_imports_in_cleaned_modules(self):
        targets = sorted([
            *ROOT.glob('features/net_age/*.py'),
            *(p for p in ROOT.glob('features/member_benefits/*.py') if p.name != 'protocol.py'),
            *ROOT.glob('features/coupons/*.py'),
            ROOT / 'features/mobile_rights/auth.py',
            ROOT / 'activities/sunday_drama/video.py',
            ROOT / 'app.py',
            ROOT / 'workspace/accounts/tokens.py',
        ])
        dead = []
        for path in targets:
            dead.extend(_find_dead_imports(path))
        self.assertEqual(dead, [], f'Unexpected dead imports found:\n' + '\n'.join(dead))

    def test_no_cross_feature_monthly_coupon_imports(self):
        checked = (
            ROOT / 'features/mobile_rights/auth.py',
            ROOT / 'activities/sunday_drama/video.py',
            ROOT / 'features/member_benefits/service.py',
            ROOT / 'features/member_benefits/_starbucks.py',
        )
        for path in checked:
            tree = ast.parse(path.read_text(encoding='utf-8'), str(path))
            for node in ast.walk(tree):
                if isinstance(node, ast.ImportFrom) and node.module and 'monthly_coupon' in node.module:
                    self.fail(f'{path.relative_to(ROOT)}:{node.lineno} still imports from {node.module}')
                if isinstance(node, ast.Import):
                    for alias in node.names:
                        if 'monthly_coupon' in alias.name:
                            self.fail(f'{path.relative_to(ROOT)}:{node.lineno} still imports {alias.name}')

    def test_app_token_path_consolidated_and_reexported(self):
        from workspace.accounts.tokens import APP_TOKEN_PATH
        from features.mobile_rights.auth import APP_TOKEN_PATH as mobile_rights_token_path
        from features.coupons.client import APP_TOKEN_PATH as coupons_token_path

        self.assertEqual(APP_TOKEN_PATH, '/leadeon-abilityopen-biz/BN/obtainToken/getBigNetToken')
        self.assertEqual(mobile_rights_token_path, APP_TOKEN_PATH)
        self.assertEqual(coupons_token_path, APP_TOKEN_PATH)

    def test_starbucks_uses_fetch_big_net_token_and_preserves_malformed_json_error(self):
        path = ROOT / 'features/member_benefits/_starbucks.py'
        tree = ast.parse(path.read_text(encoding='utf-8'), str(path))
        imported = {
            alias.name
            for node in ast.walk(tree)
            if isinstance(node, ast.ImportFrom) and node.module == 'workspace.accounts.tokens'
            for alias in node.names
        }
        self.assertIn('fetch_big_net_token', imported)
        self.assertIn('APP_AUTH_FAILURE_CODES', imported)

        from features.member_benefits.service import MemberBenefits, MemberBenefitsError
        from workspace.accounts.tokens import APP_TOKEN_PATH

        flow = Mock(cookie='JSESSIONID=abc')
        flow.call.return_value = (200, {'retCode': '000000', 'rspBody': '{malformed-json'}, {})
        service = MemberBenefits(lambda _: None, Mock(storage=None), app_factory=lambda _: flow)
        with self.assertRaises(MemberBenefitsError) as ctx:
            service._starbucks_ticket({'phone': '13800138000', 'cookie': 'JSESSIONID=abc'})
        self.assertEqual(ctx.exception.code, 'MEMBER_FORMAT')
        self.assertEqual(flow.call.call_args.args[0], APP_TOKEN_PATH)

        flow.call.return_value = (200, {'retCode': '410000'}, {})
        with self.assertRaises(MemberBenefitsError) as auth_ctx:
            service._starbucks_ticket({'phone': '13800138000', 'cookie': 'JSESSIONID=abc'})
        self.assertEqual(auth_ctx.exception.code, 'MEMBER_LOGIN_REQUIRED')
        self.assertEqual(auth_ctx.exception.status, 401)

    def test_net_age_client_docstring_repaired(self):
        from features.net_age._client import NetAgeClient

        doc = NetAgeClient.python_business_post.__doc__ or ''
        self.assertIn("Python's HTTPSConnection", doc)
        self.assertNotIn('_s().HTTPSConnection', doc)

    def test_common_modules_cold_import_without_circular_dependencies(self):
        modules = (
            'features.net_age._common',
            'features.member_benefits._common',
            'features.coupons._common',
        )
        for module_name in modules:
            result = subprocess.run(
                [sys.executable, '-c', f'import {module_name}'],
                cwd=str(ROOT),
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, f'Cold import failed for {module_name}: {result.stderr}')

        # _common modules must not depend on sibling service/use modules.
        for rel in (
            'features/net_age/_common.py',
            'features/member_benefits/_common.py',
            'features/coupons/_common.py',
        ):
            src = (ROOT / rel).read_text(encoding='utf-8')
            self.assertNotIn('from . import service', src)
            self.assertNotIn('from . import use', src)
            self.assertNotIn('def _s(', src)
            self.assertNotIn('def _u(', src)

    def test_lazy_circular_helper_calls_drastically_reduced(self):
        net_age_calls = sum(_count_lazy_module_calls(p) for p in ROOT.glob('features/net_age/*.py'))
        member_calls = sum(
            _count_lazy_module_calls(p)
            for p in ROOT.glob('features/member_benefits/*.py')
            if p.name != 'protocol.py'
        )
        coupon_calls = sum(_count_lazy_module_calls(p) for p in ROOT.glob('features/coupons/*.py'))

        self.assertLessEqual(net_age_calls, 10)
        self.assertLessEqual(member_calls, 5)
        self.assertLessEqual(coupon_calls, 25)
        self.assertLessEqual(net_age_calls + member_calls + coupon_calls, 40)

        for zero_file in (
            'features/net_age/_routes.py',
            'features/member_benefits/_campus.py',
            'features/member_benefits/_starbucks.py',
            'features/member_benefits/_suixin.py',
        ):
            self.assertEqual(_count_lazy_module_calls(ROOT / zero_file), 0, zero_file)

    def test_public_reexports_preserved(self):
        from features.net_age.service import register_net_age
        from features.member_benefits.service import register_member_benefits
        from features.coupons.captcha import register_coupon_captcha

        self.assertTrue(callable(register_net_age))
        self.assertTrue(callable(register_member_benefits))
        self.assertTrue(callable(register_coupon_captcha))


if __name__ == '__main__':
    unittest.main()
