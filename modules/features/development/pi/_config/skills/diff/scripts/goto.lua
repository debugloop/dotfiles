-- Runs inside a diffbandit nvim through `nvim --server`. goto.sh loads it with dofile.
-- It uses diffbandit internals (diffbandit.state, diffbandit.host.panel_api); a plugin refactor can break it.
return function(path, line, side)
	local state = require("diffbandit.state")
	local panel_api = require("diffbandit.host.panel_api")

	local tab, session
	for t, s in pairs(state.sessions) do
		if s and not s.disposed then
			tab, session = t, s
			break
		end
	end
	if not session then
		return "error: no diffbandit session in this nvim"
	end

	local entries = (session.file_queue or {}).entries or {}
	local index
	for i, entry in ipairs(entries) do
		if entry.path == path then
			index = i
			break
		end
	end
	if not index then
		for i, entry in ipairs(entries) do
			if tostring(entry.path):sub(-#path) == path then
				if index then
					return "error: " .. path .. " matches more than one file"
				end
				index = i
			end
		end
	end
	if not index then
		return "error: " .. path .. " is not in this diff"
	end

	vim.api.nvim_set_current_tabpage(tab)
	panel_api.goto_queue_file(session, index, "top", {})

	-- Loading the file is asynchronous, so place the cursor once the pane shows it.
	local win_key = side == "left" and "left_win" or "right_win"
	local tries = 0
	local function place()
		tries = tries + 1
		local s = state.sessions[tab] or session
		local win = s[win_key]
		local shown = s.file_queue_index == index and win and vim.api.nvim_win_is_valid(win)
		if not shown then
			if tries < 40 then
				vim.defer_fn(place, 50)
			end
			return
		end
		vim.api.nvim_set_current_win(win)
		if line and line > 0 then
			local last = vim.api.nvim_buf_line_count(vim.api.nvim_win_get_buf(win))
			pcall(vim.api.nvim_win_set_cursor, win, { math.min(line, last), 0 })
			vim.cmd("normal! zt")
		end
	end
	vim.schedule(place)
	return "ok " .. index .. " " .. entries[index].path
end
