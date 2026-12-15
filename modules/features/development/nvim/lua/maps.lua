vim.g.mapleader = " "

-- register a mapping for two keys at once (e.g. for different keyboards)
local function map2(modes, key1, key2, action, opts)
  vim.keymap.set(modes, key1, action, opts)
  vim.keymap.set(modes, key2, action, opts)
end

vim.keymap.set({ "i", "c" }, "<c-bs>", "<c-w>")

vim.keymap.set("n", "<c-s>", ":w<cr>", { desc = "write" })
vim.keymap.set({ "n", "i" }, "<pageup>", "<c-u>", { desc = "scroll half a page up" })
vim.keymap.set({ "n", "i" }, "<pagedown>", "<c-d>", { desc = "scroll half a page down" })
vim.keymap.set({ "n", "i" }, "<s-pageup>", "<c-b>", { desc = "scroll a page up" })
vim.keymap.set({ "n", "i" }, "<s-pagedown>", "<c-f>", { desc = "scroll a page down" })
local function buffer_or_diff_file(command, file_key)
  return function()
    local diffbandit = package.loaded["diffbandit"]
    if diffbandit and diffbandit.is_running({ tab = vim.api.nvim_get_current_tabpage(), panel = true }) then
      return file_key
    end
    return "<Cmd>" .. command .. "<CR>"
  end
end
vim.keymap.set("n", "<s-left>", buffer_or_diff_file("bprevious", "[f"), {
  expr = true,
  remap = true,
  desc = "Previous buffer or diff file",
})
vim.keymap.set("n", "<s-right>", buffer_or_diff_file("bnext", "]f"), {
  expr = true,
  remap = true,
  desc = "Next buffer or diff file",
})
vim.keymap.set("n", "<s-down>", "J", { desc = "merge line down" })

-- better up/down
vim.keymap.set("n", "j", [[ v:count > 1 ? "m'" . v:count . "j" : "gj" ]], { expr = true, silent = true })
vim.keymap.set("n", "k", [[ v:count > 1 ? "m'" . v:count . "k" : "gk" ]], { expr = true, silent = true })

-- smart beginning and end of line
map2("n", "<home>", "H", function()
  local _, _, col, _ = unpack(vim.fn.getpos("."))
  vim.cmd("normal! ^")
  if col == vim.fn.getpos(".")[3] then
    vim.cmd("normal! 0")
  end
end, { desc = "go to start of line" })
map2({ "o", "x" }, "<home>", "H", "^", { desc = "go to start of line" })
map2("n", "<end>", "L", function()
  local row, col = unpack(vim.api.nvim_win_get_cursor(0))
  local ok, comment_start_col = pcall(function()
    local parser = vim.treesitter.get_parser(0)
    if not parser then
      return nil
    end

    local trees = parser:parse()
    if not trees or not trees[1] then
      return nil
    end

    local root = trees[1]:root()
    if not root then
      return nil
    end

    local start_col
    local function find_comment(node)
      if node:type() == "comment" then
        local sr, sc = node:range()
        if sr == row - 1 then
          start_col = sc
          return
        end
      end
      for child in node:iter_children() do
        local sr, _, er = child:range()
        if sr <= row - 1 and er >= row - 1 then
          find_comment(child)
        end
      end
    end
    find_comment(root)
    return start_col
  end)

  if not ok or comment_start_col == nil then
    vim.cmd("normal! $")
    return
  end

  local line_len = #vim.api.nvim_get_current_line() - 1
  if col >= line_len then
    vim.api.nvim_win_set_cursor(0, { row, comment_start_col })
  elseif col >= comment_start_col then
    vim.api.nvim_win_set_cursor(0, { row, line_len })
  else
    vim.api.nvim_win_set_cursor(0, { row, comment_start_col })
  end
end, { desc = "go to end of line / begin of eol comment" })
map2({ "o", "x" }, "<end>", "L", "$", { desc = "go to end of line" })

-- better paste
vim.keymap.set({ "n", "x" }, "<leader>p", function()
  vim.fn.setreg("+", vim.fn.getreg("+"), "V")
  vim.cmd.normal('"+p')
end, { desc = "paste as lines" })

-- jump back to last position
vim.keymap.set("n", "<bs>", "<c-o>", { desc = "jump backwards" })
vim.keymap.set("n", "<s-bs>", "<c-i>", { desc = "jump forwards" })
vim.keymap.set("n", "gl", function()
  local lcount = vim.api.nvim_buf_line_count(0)
  local last_change = vim.api.nvim_buf_get_mark(0, ".")
  if last_change[1] > 0 and last_change[1] <= lcount then
    if pcall(vim.api.nvim_win_set_cursor, 0, last_change) then
      vim.cmd.normal("m'")
    end
    return
  end
  local last_leave = vim.api.nvim_buf_get_mark(0, '"')
  if last_leave[1] > 0 and last_leave[1] <= lcount then
    if pcall(vim.api.nvim_win_set_cursor, 0, last_leave) then
      vim.cmd.normal("m'")
    end
    return
  end
end, { desc = "jump to last leave or last edit" })

-- move visual blocks
vim.keymap.set("x", "J", ":m '>+1<cr>gv=gv", { silent = true, desc = "move block down" })
vim.keymap.set("x", "K", ":m '<-2<cr>gv=gv", { silent = true, desc = "move block up" })

-- stay in visual after indent
vim.keymap.set("x", "<", "<gv", { desc = "deindent and reselect" })
vim.keymap.set("x", ">", ">gv", { desc = "indent and reselect" })

vim.keymap.set("n", "<esc>", function()
  vim.cmd.nohlsearch()
  vim.cmd.normal({ args = { "\027" }, bang = true })
  local state = package.loaded["diffbandit.state"]
  local session = state and state.sessions[vim.api.nvim_get_current_tabpage()]
  local win = vim.api.nvim_get_current_win()
  if
    session
    and not session.disposed
    and session.file_queue
    and session.file_queue.kind == "git"
    and (win == session.left_win or win == session.right_win)
    and session.focus_commit_panel_for_current_file
  then
    session:focus_commit_panel_for_current_file()
  end
end, { desc = "Clear search and focus the diff sidebar" })

-- window movement
map2("n", "<c-h>", "<c-left>", "<c-w>h", { desc = "move focus to left window" })
map2("n", "<c-j>", "<c-down>", "<c-w>j", { desc = "move focus to window below" })
map2("n", "<c-k>", "<c-up>", "<c-w>k", { desc = "move focus to window above" })
map2("n", "<c-l>", "<c-right>", "<c-w>l", { desc = "move focus to right window" })

-- same for terminal and insert mode
map2({ "i", "t" }, "<c-h>", "<c-left>", "<c-\\><c-n><c-w>h", { desc = "move focus to left window" })
map2({ "i", "t" }, "<c-j>", "<c-down>", "<c-\\><c-n><c-w>j", { desc = "move focus to window below" })
map2({ "i", "t" }, "<c-k>", "<c-up>", "<c-\\><c-n><c-w>k", { desc = "move focus to window above" })
map2({ "i", "t" }, "<c-l>", "<c-right>", "<c-\\><c-n><c-w>l", { desc = "move focus to right window" })

-- window control for terminals
vim.keymap.set({ "t" }, "<c-w>", "<c-\\><c-n><c-w>", { desc = "window control" })

-- banish weird default mappings
vim.keymap.set("n", "gQ", "<nop>") -- ex mode
vim.keymap.set({ "n", "x" }, "s", "<nop>") -- substitute char
vim.keymap.set("n", "S", "<nop>") -- substitute rest of line

-- indent on insert in empty lines
vim.keymap.set("n", "i", function()
  if #vim.fn.getline(".") == 0 then
    return [["_cc]]
  else
    return "i"
  end
end, { desc = "enter insert mode", expr = true })

-- no yank delete
vim.keymap.set("n", "dd", function()
  if vim.api.nvim_get_current_line():match("^%s*$") then
    return '"_dd'
  else
    return "dd"
  end
end, { desc = "delete line", expr = true })

-- open jumplist
vim.keymap.set("n", "<leader>sj", function()
  local has_snacks = pcall(require, "snacks")
  if has_snacks then
    Snacks.picker.jumps()
    return
  end
  local jumplist = vim.fn.getjumplist()[1]
  local qf_list = {}
  for _, v in ipairs(jumplist) do
    if vim.fn.bufloaded(v.bufnr) == 1 then
      table.insert(qf_list, {
        bufnr = v.bufnr,
        lnum = v.lnum,
        col = v.col,
        text = vim.api.nvim_buf_get_lines(v.bufnr, v.lnum - 1, v.lnum, false)[1],
      })
    end
  end
  vim.fn.setqflist(qf_list, " ")
  vim.cmd.cwindow()
end, { desc = "Jumplist" })

-- open changelist
vim.keymap.set("n", "<leader>sC", function()
  local qf_list = {}
  for _, buf in ipairs(vim.api.nvim_list_bufs()) do
    if vim.api.nvim_buf_is_loaded(buf) then
      local changelist = vim.fn.getchangelist()[1]
      local seen = {}
      for _, v in ipairs(changelist) do
        if not seen[v.lnum] then
          seen[v.lnum] = true
          table.insert(qf_list, {
            bufnr = buf,
            lnum = v.lnum,
            col = v.col,
            text = vim.api.nvim_buf_get_lines(buf, v.lnum - 1, v.lnum, false)[1],
          })
        end
      end
    end
  end
  vim.fn.setqflist(qf_list, " ")
  local has_snacks = pcall(require, "snacks")
  if has_snacks then
    Snacks.picker.qflist({ title = "Changelist" })
  else
    vim.cmd.cwindow()
  end
end, { desc = "Changelist" })

-- toggle quickfix (overwritten by snacks plugin)
vim.keymap.set("n", "<leader><leader>", function()
  vim.cmd.cwindow()
end, { desc = "open quickfix" })
