local symbols = require("./symbols.luau")
local M = {}

function M.apply(workspaces, event)
	if event.Disconnected then
		return {}, true
	elseif event.WorkspacesChanged then
		return event.WorkspacesChanged.workspaces, true
	end

	local activation = event.WorkspaceActivated
	if activation then
		local target
		for _, workspace in ipairs(workspaces) do
			if workspace.id == activation.id then
				target = workspace
				break
			end
		end
		if not target then
			return workspaces, false
		end
		for _, workspace in ipairs(workspaces) do
			if workspace.output == target.output then
				workspace.is_active = workspace.id == target.id
			end
			if activation.focused then
				workspace.is_focused = workspace.id == target.id
			end
		end
		return workspaces, true
	end

	local window = event.WorkspaceActiveWindowChanged
	local urgency = event.WorkspaceUrgencyChanged
	for _, workspace in ipairs(workspaces) do
		if window and workspace.id == window.workspace_id then
			workspace.active_window_id = window.active_window_id
			return workspaces, true
		elseif urgency and workspace.id == urgency.id then
			workspace.is_urgent = urgency.urgent
			return workspaces, true
		end
	end
	return workspaces, false
end

function M.cleanupCandidates(workspaces)
	local candidates = {}
	for _, workspace in ipairs(workspaces) do
		-- Keep staging available during a launch. The launcher removes its name afterward.
		if
			workspace.name ~= nil
			and workspace.name ~= "launcher-staging"
			and workspace.active_window_id == nil
			and not workspace.is_active
		then
			table.insert(candidates, workspace)
		end
	end
	return candidates
end

function M.items(workspaces, output, icons, hovered, settings)
	settings = settings or {}
	local items = {}
	for _, workspace in ipairs(workspaces) do
		if output ~= nil and workspace.output == output then
			local icon = workspace.name and (icons[workspace.name] or icons.default)
			local glyphs = icon and { icon.glyph } or symbols.glyphs(workspace.symbol)
			local opticalScale = 1
			if icon == icons.web then
				opticalScale = 1.2
			elseif icon == icons.personal then
				opticalScale = 1.1
			end
			local empty = workspace.active_window_id == nil
			local fill = settings.occupied_color or "#00000000"
			local color = workspace.is_urgent and (settings.urgent_color or "error") or nil
			local opacity = 1
			if workspace.is_active then
				fill = settings.focused_color or "primary_container"
			elseif empty then
				fill = settings.empty_color or "#00000000"
				opacity = workspace.is_urgent and 1 or 0.55
			end
			table.insert(items, {
				id = workspace.id,
				index = workspace.idx,
				glyphs = glyphs,
				fill = fill,
				color = color,
				opacity = opacity,
				fontSize = 14 * opticalScale * (hovered == workspace.id and 1.25 or 1),
			})
		end
	end
	table.sort(items, function(a, b)
		return a.index < b.index
	end)
	return items
end

function M.action(name, id)
	local args = {}
	if id ~= nil then
		args.reference = { Id = id }
	end
	return { Action = { [name] = args } }
end

return M
