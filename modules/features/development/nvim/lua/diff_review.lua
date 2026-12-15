local M = {}
local api, uv = vim.api, vim.uv

local function context(source_only)
  local buf = api.nvim_get_current_buf()
  if not source_only and vim.b[buf].diff_review_root then
    return vim.b[buf].diff_review_root
  end
  local state = require("diffbandit.state")
  local tab = api.nvim_get_current_tabpage()
  local host = state.sessions[tab] or (not source_only and state.panels[tab])
  local queue = host and host.file_queue
  if not queue or queue.kind ~= "git" then
    return
  end
  local win = api.nvim_get_current_win()
  if not source_only or (host.source_reference and (win == host.left_win or win == host.right_win)) then
    return queue.root, host
  end
end

local function draft_path(root)
  return vim.fn.stdpath("state")
    .. "/diffbandit-review/"
    .. vim.fs.basename(root)
    .. "-"
    .. vim.fn.sha256(root)
    .. "/review.md"
end

local function draft(root)
  local path = draft_path(root)
  vim.fn.mkdir(vim.fs.dirname(path), "p", 448)
  local buf = vim.fn.bufadd(path)
  vim.bo[buf].undofile = false
  vim.b[buf].diff_review_root = root
  vim.fn.bufload(buf)
  vim.cmd.checktime(buf)
  return buf
end

local function warn(message)
  vim.notify(message, vim.log.levels.WARN, { title = "Diff Bandit review" })
end

local function save(buf)
  local ok, err = pcall(api.nvim_buf_call, buf, function()
    vim.cmd("silent write")
  end)
  if not ok then
    warn(err)
  end
  return ok
end

-- A draft is optional preamble text followed by blocks of the form
-- "### <path>:<first>[-<last>][ (old)]", a blank line, and the comment body.
-- " (old)" marks comments on the left (base) pane.
local function parse_heading(line)
  local rest = line:match("^### (.+)$")
  if not rest then
    return
  end
  local side = "right"
  if rest:sub(-6) == " (old)" then
    side, rest = "left", rest:sub(1, -7)
  end
  local path, first, last = rest:match("^(.*):(%d+)%-(%d+)$")
  if not path then
    path, first = rest:match("^(.*):(%d+)$")
    last = first
  end
  if path then
    return { path = path, side = side, first = tonumber(first), last = tonumber(last) }
  end
end

local function trim_blank(lines)
  while lines[1] and vim.trim(lines[1]) == "" do
    table.remove(lines, 1)
  end
  while lines[#lines] and vim.trim(lines[#lines]) == "" do
    table.remove(lines)
  end
  return lines
end

local function parse(lines)
  local preamble, blocks, current = {}, {}, nil
  for _, line in ipairs(lines) do
    local heading = parse_heading(line)
    if heading then
      heading.heading, heading.body = line, {}
      blocks[#blocks + 1] = heading
      current = heading
    elseif current then
      current.body[#current.body + 1] = line
    else
      preamble[#preamble + 1] = line
    end
  end
  for _, block in ipairs(blocks) do
    trim_blank(block.body)
  end
  return trim_blank(preamble), blocks
end

local function serialize(preamble, blocks)
  local lines = vim.deepcopy(preamble)
  for _, block in ipairs(blocks) do
    if #lines > 0 then
      lines[#lines + 1] = ""
    end
    vim.list_extend(lines, { block.heading, "" })
    vim.list_extend(lines, block.body)
  end
  return lines
end

-- Read draft comments without loading the draft into a buffer.
local cache = {}
local function comments(root)
  local path = draft_path(root)
  local buf = vim.fn.bufnr(path)
  local key, lines
  if buf > 0 and api.nvim_buf_is_loaded(buf) then
    key = "b" .. api.nvim_buf_get_changedtick(buf)
  else
    local stat = uv.fs_stat(path)
    key = stat and ("f" .. stat.mtime.sec .. "." .. stat.mtime.nsec .. "." .. stat.size) or "none"
  end
  local hit = cache[root]
  if hit and hit.key == key then
    return hit.blocks
  end
  if key:sub(1, 1) == "b" then
    lines = api.nvim_buf_get_lines(buf, 0, -1, false)
  elseif key ~= "none" then
    lines = vim.fn.readfile(path)
  end
  local _, blocks = parse(lines or {})
  cache[root] = { key = key, blocks = blocks }
  return blocks
end

local function pane_side(host, win)
  return win == host.left_win and "left" or win == host.right_win and "right" or nil
end

local function pane_path(host, side)
  local source = host[side]
  return source and (source.git_relpath or (source.path and vim.fn.fnamemodify(source.path, ":.")))
end

local function redraw_panes()
  local state = package.loaded["diffbandit.state"]
  for _, host in pairs(state and state.sessions or {}) do
    for _, win in ipairs({ host.left_win, host.right_win }) do
      if win and api.nvim_win_is_valid(win) then
        pcall(api.nvim__redraw, { win = win, valid = false })
      end
    end
  end
end

-- Find the comment to edit: the exact range in Visual mode, else any comment
-- that covers the cursor line.
local function find(blocks, path, side, first, last, exact)
  for index, block in ipairs(blocks) do
    if block.path == path and block.side == side then
      if exact and block.first == first and block.last == last then
        return index
      end
      if not exact and block.first <= first and first <= block.last then
        return index
      end
    end
  end
end

local submit, rows_for, resolve, choose

-- Edit the draft in a float. The title shows the send target.
-- Enter (Normal mode) sends and closes on success; t changes the target; q closes.
local function open_at(root, heading)
  local buf = draft(root)
  local win = vim.fn.win_findbuf(buf)[1]
  local function show_target()
    local peer, why = resolve(root)
    local title = peer and (" Review → @" .. peer.name .. " ") or (" Review → ? (" .. why .. ") ")
    if api.nvim_win_is_valid(win) then
      api.nvim_win_set_config(win, { title = title, title_pos = "center" })
    end
  end
  if win then
    api.nvim_set_current_win(win)
  else
    local width = math.min(100, vim.o.columns - 8)
    local height = math.min(30, vim.o.lines - 6)
    win = api.nvim_open_win(buf, true, {
      relative = "editor",
      width = width,
      height = height,
      row = math.floor((vim.o.lines - height) / 2) - 1,
      col = math.floor((vim.o.columns - width) / 2),
      border = "rounded",
      title = " Review ",
      title_pos = "center",
      footer = " <CR> send · t target · q close ",
      footer_pos = "center",
    })
    vim.wo[win].wrap = true
    vim.wo[win].linebreak = true
  end
  show_target()
  local function close()
    if vim.bo[buf].modified then
      save(buf)
    end
    if api.nvim_win_is_valid(win) then
      api.nvim_win_close(win, true)
    end
    redraw_panes()
  end
  local opts = { buffer = buf, nowait = true }
  vim.keymap.set("n", "q", close, vim.tbl_extend("force", opts, { desc = "Save and close the review draft" }))
  vim.keymap.set("n", "t", function()
    choose(root, function()
      if api.nvim_win_is_valid(win) then
        api.nvim_set_current_win(win)
      end
      show_target()
    end)
  end, vim.tbl_extend("force", opts, { desc = "Change the send target" }))
  vim.keymap.set("n", "<CR>", function()
    submit(root, function(sent)
      if sent then
        close()
      elseif api.nvim_win_is_valid(win) then
        api.nvim_set_current_win(win)
        show_target()
      end
    end)
  end, vim.tbl_extend("force", opts, { desc = "Send the review" }))
  local group = api.nvim_create_augroup("diff_review_float", { clear = true })
  api.nvim_create_autocmd("WinLeave", {
    group = group,
    buffer = buf,
    callback = vim.schedule_wrap(function()
      -- Pickers and prompts open floats; close only when focus goes to a normal window.
      local current = api.nvim_get_current_win()
      if api.nvim_win_is_valid(win) and current ~= win and api.nvim_win_get_config(current).relative == "" then
        api.nvim_del_augroup_by_id(group)
        close()
      end
    end),
  })
  for row, line in ipairs(api.nvim_buf_get_lines(buf, 0, -1, false)) do
    if line == heading then
      api.nvim_win_set_cursor(win, { row, 0 })
      return
    end
  end
end

local function comment()
  local root, host = context(true)
  if not root then
    warn("Select lines in a Diff Bandit source pane.")
    return
  end
  local visual = vim.fn.mode():match("^[vV\022]") ~= nil
  local first, last = vim.fn.line("v"), vim.fn.line(".")
  local reference = host:source_reference(math.min(first, last), math.max(first, last))
  local target = reference and parse_heading("### " .. reference)
  if not target then
    warn("Select lines in a Diff Bandit source pane.")
    return
  end
  local side = pane_side(host, api.nvim_get_current_win())
  if visual then
    vim.cmd.normal({ args = { "\027" }, bang = true })
  end
  local preamble, blocks = parse(api.nvim_buf_get_lines(draft(root), 0, -1, false))
  local index = find(blocks, target.path, side, target.first, target.last, visual)
  local existing = index and blocks[index]
  if existing and #existing.body > 1 then
    open_at(root, existing.heading)
    return
  end
  local heading = existing and existing.heading or ("### " .. reference .. (side == "left" and " (old)" or ""))
  vim.ui.input({
    prompt = heading:sub(5) .. " — " .. (existing and "Edit comment (empty deletes): " or "Comment: "),
    default = existing and existing.body[1] or nil,
  }, function(text)
    if not text or (not existing and vim.trim(text) == "") then
      return
    end
    local buf = draft(root)
    preamble, blocks = parse(api.nvim_buf_get_lines(buf, 0, -1, false))
    index = find(blocks, target.path, side, target.first, target.last, visual)
    if vim.trim(text) == "" then
      if index then
        table.remove(blocks, index)
      end
    else
      local block = index and blocks[index] or { heading = heading }
      block.body = vim.split(text, "\n", { plain = true })
      if not index then
        blocks[#blocks + 1] = block
      end
    end
    api.nvim_buf_set_lines(buf, 0, -1, false, serialize(preamble, blocks))
    save(buf)
    redraw_panes()
  end)
end

local function open()
  open_at(context())
end

local function label(block)
  local range = block.first == block.last and tostring(block.first) or (block.first .. "-" .. block.last)
  return block.path .. ":" .. range .. (block.side == "left" and " (old)" or "")
end

-- Jump to a comment. Switch the review to its file first when needed.
local function jump(host, block)
  if pane_path(host, block.side) ~= block.path then
    local index
    for i, entry in ipairs(host.file_queue.entries or {}) do
      if entry.path == block.path then
        index = i
        break
      end
    end
    if not index then
      warn(block.path .. " is not in this review.")
      return
    end
    if not host:goto_queue_file(index, "top", {}) then
      return
    end
  end
  local win = host[block.side .. "_win"]
  local row = rows_for(host, block.side)[block.first]
  if not (row and win and api.nvim_win_is_valid(win)) then
    warn(label(block) .. " is not in the diff.")
    return
  end
  api.nvim_set_current_win(win)
  vim.cmd("normal! m'")
  api.nvim_win_set_cursor(win, { row + 1, 0 })
  vim.cmd("normal! zz")
end

local function list()
  local root = context()
  local state = require("diffbandit.state")
  local tab = api.nvim_get_current_tabpage()
  local host = state.sessions[tab] or state.panels[tab]
  local _, blocks = parse(api.nvim_buf_get_lines(draft(root), 0, -1, false))
  if #blocks == 0 then
    warn("The review has no comments.")
    return
  end
  vim.ui.select(blocks, {
    prompt = "Review comments",
    format_item = function(block)
      return label(block) .. "  " .. (block.body[1] or "")
    end,
  }, function(block)
    if block and host and host.file_queue then
      jump(host, block)
    end
  end)
end

local function discard()
  local root = context()
  local buf = draft(root)
  if vim.trim(table.concat(api.nvim_buf_get_lines(buf, 0, -1, false), "\n")) == "" then
    warn("There is no review to discard.")
    return
  end
  vim.ui.select({ "Discard", "Keep" }, { prompt = "Discard the review draft?" }, function(choice)
    if choice ~= "Discard" or (vim.bo[buf].modified and not save(buf)) then
      return
    end
    local path = api.nvim_buf_get_name(buf)
    local archive = vim.fs.dirname(path) .. "/discarded-" .. os.date("%Y%m%d-%H%M%S") .. ".md"
    local ok, err = uv.fs_rename(path, archive)
    if not ok then
      warn("Cannot discard the draft: " .. err)
      return
    end
    api.nvim_buf_call(buf, function()
      vim.cmd("silent edit!")
    end)
    redraw_panes()
    vim.notify("Review discarded. Saved as " .. vim.fs.basename(archive) .. ".")
  end)
end

-- Show draft comments as end-of-line virtual text. End-of-line text adds no
-- screen rows, so Diff Bandit pane alignment stays intact.
local ns = api.nvim_create_namespace("diff_review")
local visible = {}

function rows_for(host, side)
  host.diff_review_rows = host.diff_review_rows or {}
  local cached = host.diff_review_rows[side]
  if cached and cached.view == host.view then
    return cached.rows
  end
  local rows = {}
  if host[side] and host[side].editable then
    setmetatable(rows, {
      __index = function(_, line)
        return line - 1
      end,
    })
  else
    for _, meta in ipairs(host.view and host.view.line_meta or {}) do
      local index, line = meta[side .. "_index"], meta[side .. "_line"]
      if index and line then
        rows[line] = index - 1
      end
    end
  end
  host.diff_review_rows[side] = { view = host.view, rows = rows }
  return rows
end

local function on_win(_, win)
  visible[win] = nil
  local state = package.loaded["diffbandit.state"]
  local host = state and state.sessions[api.nvim_win_get_tabpage(win)]
  local queue = host and host.file_queue
  local side = host and pane_side(host, win)
  if not (side and queue and queue.kind == "git") or api.nvim_win_get_buf(win) ~= host[side .. "_buf"] then
    return false
  end
  local path = pane_path(host, side)
  local blocks = path and comments(queue.root)
  if not blocks or #blocks == 0 then
    return false
  end
  local rows, marks = rows_for(host, side), {}
  for _, block in ipairs(blocks) do
    local row = block.path == path and block.side == side and rows[block.first]
    if row then
      local text = (block.body[1] or "") .. (#block.body > 1 and " …" or "")
      local range = block.first == block.last and "" or (" [" .. block.first .. "-" .. block.last .. "]")
      marks[row] = { { "  💬 " .. text .. range, "DiffReviewComment" } }
    end
  end
  visible[win] = marks
  return next(marks) ~= nil
end

local function on_line(_, win, buf, row)
  local marks = visible[win]
  local text = marks and marks[row]
  if text then
    api.nvim_buf_set_extmark(buf, ns, row, 0, { virt_text = text, virt_text_pos = "eol", ephemeral = true })
  end
end

-- All live hcom peers. Peers whose directory is in this worktree come first.
-- hcom records the launch directory, so an agent that works in a worktree it
-- did not start in does not match; pick it once with "t" and it is kept.
local function peers(root)
  if vim.fn.executable("hcom") ~= 1 then
    return nil, "hcom is not installed."
  end
  local result = vim.system({ "hcom", "list", "--json" }, { text = true }):wait(3000)
  local ok, list = pcall(vim.json.decode, result.stdout or "")
  if result.code ~= 0 or not ok or type(list) ~= "table" then
    return nil, "hcom list failed: " .. vim.trim(result.stderr or "")
  end
  local found = {}
  for _, peer in ipairs(list) do
    local address = peer.base_name
    if
      type(address) == "string"
      and address:match("^[%w_-]+$")
      and address:sub(-1) ~= "-"
      and peer.process_bound
      and peer.status ~= "inactive"
    then
      local dir = type(peer.directory) == "string" and uv.fs_realpath(peer.directory) or nil
      found[#found + 1] = {
        name = peer.name,
        address = address,
        tool = peer.tool or "?",
        status = peer.status or "?",
        dir = dir,
        local_match = dir ~= nil and (dir == root or vim.startswith(dir, root .. "/")),
      }
    end
  end
  table.sort(found, function(a, b)
    if a.local_match ~= b.local_match then
      return a.local_match
    end
    return a.name < b.name
  end)
  return found
end

local function target_file(root)
  return vim.fs.dirname(draft_path(root)) .. "/target"
end

-- The send target: the stored choice while that peer is alive, else the only
-- peer in this worktree. Returns the peer or nil, and a short status text.
function resolve(root)
  local list, err = peers(root)
  if not list then
    return nil, err
  end
  local stored = vim.fn.filereadable(target_file(root)) == 1 and vim.fn.readfile(target_file(root))[1] or nil
  local matches = {}
  for _, peer in ipairs(list) do
    if peer.address == stored then
      return peer
    end
    if peer.local_match then
      matches[#matches + 1] = peer
    end
  end
  if stored then
    return nil, "@" .. stored .. " is offline"
  end
  if #matches == 1 then
    return matches[1]
  end
  return nil, #matches == 0 and "no agent in this worktree" or (#matches .. " agents in this worktree")
end

function choose(root, callback)
  local list, err = peers(root)
  if not list or #list == 0 then
    warn(err or "No live hcom agent.")
    return
  end
  vim.ui.select(list, {
    prompt = "Send review to:",
    format_item = function(peer)
      local dir = peer.dir and vim.fn.fnamemodify(peer.dir, ":~") or "?"
      return (peer.local_match and "● " or "  ")
        .. "@"
        .. peer.name
        .. "  "
        .. peer.tool
        .. " "
        .. peer.status
        .. "  "
        .. dir
    end,
  }, function(peer)
    if peer then
      vim.fn.writefile({ peer.address }, target_file(root))
      callback(peer)
    end
  end)
end

local function fail(message)
  vim.notify(message, vim.log.levels.ERROR, { title = "Diff Bandit review" })
end

local function read(path)
  local file, err = io.open(path, "rb")
  if not file then
    return nil, err
  end
  local text, read_err = file:read("*a")
  file:close()
  return text, read_err
end

-- Send the draft. Returns true when hcom confirms delivery. Without a
-- resolved target, ask for one first; on_done receives the result then.
function submit(root, on_done)
  root = root or context()
  on_done = on_done or function() end
  local buf = draft(root)
  if vim.trim(table.concat(api.nvim_buf_get_lines(buf, 0, -1, false), "\n")) == "" then
    warn("There is no review to send.")
    return on_done(false)
  end
  local function send(peer)
    if vim.bo[buf].modified and not save(buf) then
      return on_done(false)
    end
    local path = api.nvim_buf_get_name(buf)
    local text, err = read(path)
    if not text or vim.trim(text) == "" then
      warn(err or "There is no review to send.")
      return on_done(false)
    end
    local result = vim
      .system(
        { "hcom", "send", "@" .. peer.address, "--from", "bigboss", "--intent", "request", "--stdin", "--json" },
        { stdin = text, text = true }
      )
      :wait(5000)
    local ok, receipt = pcall(vim.json.decode, result.stdout or "")
    if
      result.code ~= 0
      or not ok
      or type(receipt) ~= "table"
      or not vim.deep_equal(receipt.delivered_to, { peer.address })
    then
      local detail = vim.trim((result.stderr or "") .. " " .. (ok and "" or (result.stdout or "")))
      if result.code == 124 then
        detail = "hcom timed out after 5 s. " .. detail
      end
      fail("Review NOT sent to @" .. peer.name .. ". The draft is unchanged.\n" .. detail)
      return on_done(false)
    end
    local archive = vim.fs.dirname(path)
      .. "/round-"
      .. os.date("%Y%m%d-%H%M%S")
      .. "-"
      .. tostring(uv.hrtime())
      .. ".md"
    if read(path) ~= text then
      local wrote, status = pcall(vim.fn.writefile, vim.split(text, "\n", { plain = true }), archive, "b")
      if not wrote or status ~= 0 then
        warn("Review sent. Do not resend it. Cannot save the archive.")
      else
        warn("Review sent. The draft changed during delivery. Saved the sent text as " .. vim.fs.basename(archive))
      end
      return on_done(true)
    end
    local archived, archive_err = uv.fs_rename(path, archive)
    if not archived then
      warn("Review sent. Do not resend it. Cannot archive the draft: " .. archive_err)
      return on_done(true)
    end
    api.nvim_buf_call(buf, function()
      vim.cmd("silent edit!")
    end)
    redraw_panes()
    vim.notify("Review sent to @" .. peer.name .. " (event " .. tostring(receipt.event_id) .. ").")
    on_done(true)
  end
  local peer = resolve(root)
  if peer then
    send(peer)
  else
    choose(root, send)
  end
end

function M.setup()
  local state_dir = vim.fn.stdpath("state") .. "/diffbandit-review"
  vim.opt.backupskip:append(vim.fn.escape(state_dir, ",\\*?[]") .. "/*")
  api.nvim_set_hl(0, "DiffReviewComment", { link = "DiagnosticVirtualTextInfo", default = true })
  api.nvim_set_decoration_provider(ns, { on_win = on_win, on_line = on_line })
  vim.keymap.set({ "n", "x" }, "<leader>a", comment, { desc = "Add or edit review comment" })
  local function review(action)
    return function()
      if context() then
        action()
      else
        warn("Open a Diff Bandit review first.")
      end
    end
  end
  vim.keymap.set("n", "<leader>Ae", review(open), { desc = "Edit review (Enter sends)" })
  vim.keymap.set("n", "<leader>Al", review(list), { desc = "List review comments" })
  vim.keymap.set("n", "<leader>As", review(submit), { desc = "Send review" })
  vim.keymap.set("n", "<leader>Ad", review(discard), { desc = "Discard review draft" })
  vim.keymap.set(
    "n",
    "<leader>At",
    review(function()
      local root = context()
      choose(root, function(peer)
        vim.notify("Reviews from this worktree go to @" .. peer.name .. ".")
      end)
    end),
    { desc = "Change review target" }
  )
end

return M
