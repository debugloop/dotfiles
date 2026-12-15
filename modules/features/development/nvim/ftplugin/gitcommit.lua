vim.opt_local.wrap = true
vim.opt_local.spell = true
vim.opt_local.textwidth = 72
vim.opt_local.colorcolumn = "72"
vim.opt_local.formatoptions:append({ "t", "c" })
vim.opt_local.formatexpr = ""

vim.api.nvim_set_hl(0, "@comment.warning.gitcommit", { link = "@none" })
