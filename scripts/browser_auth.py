"""Random account setup for a disposable production browser server."""

from hashlib import scrypt
from http.cookies import SimpleCookie
import json
from secrets import token_bytes, token_urlsafe
from urllib.request import Request, urlopen


class BrowserAuth:
    accounts = {
        'AGRICULTEUR': ('agriculteur', '/signalement', 'GHAYTH_FARMER_PASSWORD_HASH'),
        'RESPONSABLE': ('responsable', '/decision-room', 'GHAYTH_MANAGER_PASSWORD_HASH'),
    }

    def __init__(self):
        self.passwords = {role: token_urlsafe(24) for role in self.accounts}
        self._manager_cookie = None

    def environment(self):
        hashes = {}
        for role, (_, _, name) in self.accounts.items():
            salt = token_bytes(16)
            derived = scrypt(self.passwords[role].encode(), salt=salt, n=16384, r=8, p=1, dklen=64)
            hashes[name] = f'scrypt${salt.hex()}${derived.hex()}'
        return hashes

    def credentials(self, role):
        return {'username': self.accounts[role][0], 'password': self.passwords[role]}

    def home(self, role):
        return self.accounts[role][1]

    def login(self, page, origin, role):
        response = page.request.post(origin + '/api/auth/login', data=self.credentials(role),
                                     headers={'Origin': origin})
        assert response.status == 200, f'{role} fixture sign-in returned HTTP {response.status}'
        assert response.json() == {'role': role, 'redirectTo': self.home(role)}

    def manager_cookie(self, origin):
        if self._manager_cookie is None:
            request = Request(origin + '/api/auth/login', json.dumps(self.credentials('RESPONSABLE')).encode(),
                              headers={'Origin': origin, 'Content-Type': 'application/json'})
            with urlopen(request, timeout=5) as response:
                assert response.status == 200
                assert json.load(response) == {'role': 'RESPONSABLE', 'redirectTo': self.home('RESPONSABLE')}
                headers = response.headers.get_all('Set-Cookie') or []
            cookies = SimpleCookie()
            for header in headers:
                cookies.load(header)
            session = next((cookie for cookie in cookies.values() if cookie['httponly']), None)
            assert session is not None, 'the manager API fixture needs an HttpOnly session cookie'
            self._manager_cookie = f'{session.key}={session.coded_value}'
        return self._manager_cookie
