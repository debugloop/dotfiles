-- no default autopair
vim.b.minipairs_disable = true

-- format
vim.opt_local.textwidth = 100
vim.opt_local.wrap = true
vim.opt_local.formatoptions:append({ "t", "c" })
vim.opt_local.formatexpr = ""

vim.opt_local.number = false
vim.opt_local.relativenumber = false
vim.opt_local.signcolumn = "no"
vim.opt_local.foldcolumn = "0"
vim.opt_local.statuscolumn = ""
