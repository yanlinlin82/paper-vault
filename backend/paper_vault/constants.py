"""Values shared by multiple backend modules.

Keeping these here prevents the HTTP user agent and the default DeepSeek
model from drifting between metadata lookup, PDF download, URL scraping and
the AI client.
"""

from __future__ import annotations

from paper_vault._version import __version__

USER_AGENT = f"PaperVault/{__version__} (mailto:paper-vault@example.com)"
DEFAULT_DEEPSEEK_MODEL = "deepseek-v4-flash-vision-exp"
