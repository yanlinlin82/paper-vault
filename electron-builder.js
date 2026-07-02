module.exports = {
  appId: "com.paper-vault.app",
  productName: "Paper Vault",
  directories: {
    output: "release",
  },
  files: ["electron/**/*", "assets/**/*", "package.json"],
  extraResources: [
    {
      from: "backend/paper_vault",
      to: "backend/paper_vault",
      filter: ["**/*"],
    },
    {
      from: "pyproject.toml",
      to: "pyproject.toml",
    },
    {
      from: "uv.lock",
      to: "uv.lock",
    },
    {
      from: "README.md",
      to: "README.md",
    },
    {
      from: "frontend/dist",
      to: "frontend/dist",
    },
  ],
  linux: {
    target: ["AppImage", "deb"],
    icon: "assets/icon.png",
    category: "Science",
    executableName: "paper-vault",
    maintainer: "Paper Vault <paper-vault@users.noreply.github.com>",
  },
  mac: {
    target: ["dmg"],
    icon: "assets/icon.png",
    category: "public.app-category.education",
  },
  win: {
    target: ["nsis"],
    icon: "assets/icon.png",
  },
};
