local mason_lspconfig = {
    "mason-org/mason-lspconfig.nvim",
    config = true,
}

local mason_tools = {
    "WhoIsSethDaniel/mason-tool-installer.nvim",
    opts = {
        ensure_installed = {
            -- lsp
            -- "gopls",
            "jsonls",
            "lua_ls",
            "ruff",
            "rust_analyzer",
            "tailwindcss",
            "tsc",
            "ty",

            -- tools
            -- "gofumpt",
            -- "golangci-lint",
            -- "golines",
            "markdownlint",
            "oxfmt",
            "oxlint",
            "rustywind",
            "stylua",
        },
    },
}

local mason = {
    "mason-org/mason.nvim",
    config = true,
}

return {
    mason,
    mason_lspconfig,
    mason_tools,
}
