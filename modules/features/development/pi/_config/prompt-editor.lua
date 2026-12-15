vim.keymap.set({ "n", "i", "v" }, "<C-g>", "<Cmd>wq<CR>")
-- Pi waits for this editor to exit. Do not suspend it.
vim.keymap.set({ "n", "i", "v" }, "<C-z>", "<Nop>")
