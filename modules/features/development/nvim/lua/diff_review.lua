local M = {}
local uv = vim.uv

local function review_dir(root)
  return vim.fn.stdpath("state") .. "/diffbandit-review/" .. vim.fs.basename(root) .. "-" .. vim.fn.sha256(root)
end

local function warn(message)
  vim.notify(message, vim.log.levels.WARN, { title = "Diff Bandit review" })
end

local function fail(message)
  vim.notify(message, vim.log.levels.ERROR, { title = "Diff Bandit review" })
end

-- The Pi launcher passes its hcom identity explicitly because a new desktop
-- window is not a child of Pi. Direct launches inside an agent inherit its name.
local function launcher()
  local name = vim.env.DIFFBANDIT_REVIEW_LAUNCHER
  if name == nil then
    name = vim.env.HCOM_INSTANCE_NAME
  end
  return name ~= "" and name or nil
end

local overrides = {}

-- All live hcom peers. Prefer the launching agent, then agents in the worktree.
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
  local owner = launcher()
  local worktree = uv.fs_realpath(root) or root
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
        launcher = owner ~= nil and (address == owner or peer.name == owner),
        local_match = dir ~= nil and (dir == worktree or vim.startswith(dir, worktree .. "/")),
      }
    end
  end
  table.sort(found, function(a, b)
    if a.launcher ~= b.launcher then
      return a.launcher
    end
    if a.local_match ~= b.local_match then
      return a.local_match
    end
    return a.name < b.name
  end)
  return found
end

local function target_file(root)
  return review_dir(root) .. "/target"
end

-- A choice made in this window overrides automatic routing. Saved choices from
-- previous windows must not send a supervisor's review to an old implementer.
local function resolve(root, list)
  local owner = launcher()
  local stored = vim.fn.filereadable(target_file(root)) == 1 and vim.fn.readfile(target_file(root))[1] or nil
  local override = overrides[root]
  local launched_by, saved, selected
  local matches = {}
  for _, peer in ipairs(list) do
    if peer.address == override then
      selected = peer
    end
    if peer.launcher then
      launched_by = peer
    end
    if peer.address == stored then
      saved = peer
    end
    if peer.local_match then
      matches[#matches + 1] = peer
    end
  end
  if override then
    return selected
  end
  if launched_by then
    return launched_by
  end
  if owner then
    if #matches == 1 then
      return matches[1]
    end
    if saved and saved.local_match then
      return saved
    end
    return nil
  end
  if stored then
    return saved
  end
  if #matches == 1 then
    return matches[1]
  end
  return nil
end

local function choose(root, list, callback)
  vim.ui.select(list, {
    prompt = "Send review to:",
    format_item = function(peer)
      local dir = peer.dir and vim.fn.fnamemodify(peer.dir, ":~") or "?"
      return (peer.launcher and "★ " or (peer.local_match and "● " or "  "))
        .. "@"
        .. peer.name
        .. (peer.launcher and " (launcher)" or "")
        .. "  "
        .. peer.tool
        .. " "
        .. peer.status
        .. "  "
        .. dir
    end,
  }, function(peer)
    if peer then
      local ok, err = pcall(function()
        vim.fn.mkdir(review_dir(root), "p", 448)
        assert(vim.fn.writefile({ peer.address }, target_file(root)) == 0, "Cannot save review target")
      end)
      if not ok then
        warn(err)
        callback(nil)
        return
      end
      overrides[root] = peer.address
      callback(peer)
    else
      callback(nil)
    end
  end)
end

local function with_target(root, callback, force_choose)
  local list, err = peers(root)
  if not list or #list == 0 then
    warn(err or "No live hcom agent.")
    callback(nil)
    return
  end
  local peer = not force_choose and resolve(root, list)
  if peer then
    callback(peer)
  else
    choose(root, list, callback)
  end
end

local function deliver(peer, text)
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
    return nil
  end
  return receipt
end

function M.submit_native(review, done)
  with_target(review.root, function(peer)
    if not peer then
      done(false)
      return
    end
    local receipt = deliver(peer, review.markdown)
    if not receipt then
      done(false)
      return
    end
    local dir = review_dir(review.root)
    local archive = dir .. "/round-" .. os.date("%Y%m%d-%H%M%S") .. "-" .. tostring(uv.hrtime()) .. ".md"
    local wrote, status = pcall(function()
      vim.fn.mkdir(dir, "p", 448)
      return vim.fn.writefile(vim.split(review.markdown, "\n", { plain = true }), archive, "b")
    end)
    if not wrote or status ~= 0 then
      warn("Review sent. Cannot save the archive.")
    end
    vim.notify("Review sent to @" .. peer.name .. " (event " .. tostring(receipt.event_id) .. ").")
    done(true)
  end)
end

local function current_review()
  local state = package.loaded["diffbandit.state"]
  local session = state and state.sessions[vim.api.nvim_get_current_tabpage()]
  local review = session and session.pr_review
  if review and review.local_review then
    return review
  end
  warn("Open a DiffBandit local review first.")
end

function M.setup()
  vim.keymap.set("n", "<leader>Ae", function()
    local review = current_review()
    if review then
      review:open_submit_modal()
    end
  end, { desc = "Edit review summary" })
  vim.keymap.set("n", "<leader>At", function()
    local review = current_review()
    if review then
      with_target(review.root, function(peer)
        if peer then
          vim.notify("Reviews from this worktree go to @" .. peer.name .. ".")
        end
      end, true)
    end
  end, { desc = "Change review target" })
end

return M
