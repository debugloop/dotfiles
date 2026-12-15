local M = {}

local shapes = {
	"circle",
	"square",
	"triangle",
	"square-rotated",
	"flare",
	"guitar-pick",
	"moon",
	"pentagon",
	"droplet",
	"ghost-3",
	"leaf",
	"cube",
	"shield",
	"cloud",
}
-- Keep legacy positions fixed when the current pool changes.
local legacyShapes = {
	"circle",
	"square",
	"triangle",
	"square-rotated",
	"medical-cross",
	"guitar-pick",
	"moon",
	"pentagon",
	"arrow-big-up",
}
local shapeSet = {}
for _, name in ipairs(shapes) do
	shapeSet[name] = true
end

function M.glyphs(symbol)
	symbol = symbol or shapes[1]
	if type(symbol) == "string" then
		return { symbol }
	end
	local glyphs = {}
	for digit in string.gmatch(string.format("%.0f", symbol), "%d") do
		table.insert(glyphs, "circle-number-" .. digit)
	end
	return glyphs
end

local function validNumber(value)
	return type(value) == "number" and value >= 1 and value < 9007199254740992 and value == math.floor(value)
end

local function restore(saved, session)
	local assignments, promote = {}, {}
	if
		type(saved) ~= "table"
		or saved.session ~= session
		or type(saved.assignments) ~= "table"
		or (saved.version ~= 1 and saved.version ~= 2 and saved.version ~= 3)
	then
		return assignments, promote
	end
	for id, symbol in pairs(saved.assignments) do
		if saved.version == 3 then
			if validNumber(symbol) and validNumber(saved.shape_count) and saved.shape_count < #shapes then
				promote[id] = true
			else
				assignments[id] = symbol
			end
		elseif validNumber(symbol) then
			local oldSize = saved.version == 1 and 7 or 9
			if symbol <= oldSize then
				assignments[id] = legacyShapes[symbol]
			else
				promote[id] = true
			end
		end
		if assignments[id] == "medical-cross" then
			assignments[id] = "flare"
		end
	end
	return assignments, promote
end

local function sessionIdentity()
	local socket = noctalia.getenv("NIRI_SOCKET")
	local boot = noctalia.readFile("/proc/sys/kernel/random/boot_id")
	local info = socket and socket ~= "" and noctalia.fileInfo(socket)
	if not info or not boot or boot == "" then
		return nil
	end
	return boot:gsub("%s+$", "") .. ":" .. socket .. ":" .. string.format("%.0f", math.floor(info.mtime))
end

function M.new()
	local session = sessionIdentity()
	local directory, directoryError = noctalia.pluginDataDir()
	local path = session and directory and (directory .. "/workspace-symbols.json")
	local assignments, promote = {}, {}
	local lastSaved
	local pendingSave
	local saveFailed = false
	if path then
		lastSaved = noctalia.readFile(path)
		assignments, promote = restore(lastSaved and noctalia.json.decode(lastSaved), session)
	elseif not directory then
		noctalia.log("Cannot persist workspace symbols: " .. tostring(directoryError))
	else
		noctalia.log("Cannot identify the Niri session. Workspace symbols will not persist")
	end

	local store = {}

	function store.save()
		if not pendingSave then
			return
		end
		local ok, err = noctalia.writeFile(path .. ".tmp", pendingSave)
		if ok then
			ok, err = noctalia.renameFile(path .. ".tmp", path)
		end
		if ok then
			lastSaved = pendingSave
			pendingSave = nil
			saveFailed = false
		elseif not saveFailed then
			noctalia.log("Cannot save workspace symbols: " .. tostring(err))
			saveFailed = true
		end
	end

	function store.assign(workspaces)
		local ordered = {}
		for _, workspace in ipairs(workspaces) do
			table.insert(ordered, workspace)
		end
		table.sort(ordered, function(a, b)
			return a.id < b.id
		end)

		local nextAssignments = {}
		local used = {}
		for _, workspace in ipairs(ordered) do
			local id = tostring(workspace.id)
			local symbol = assignments[id]
			if ((type(symbol) == "string" and shapeSet[symbol]) or validNumber(symbol)) and not used[symbol] then
				nextAssignments[id] = symbol
				used[symbol] = true
			end
		end

		local freeShape, freeNumber = 1, 1
		for _, workspace in ipairs(ordered) do
			local id = tostring(workspace.id)
			if (workspace.name == nil or promote[id]) and nextAssignments[id] == nil then
				while freeShape <= #shapes and used[shapes[freeShape]] do
					freeShape = freeShape + 1
				end
				local symbol = shapes[freeShape]
				if not symbol then
					while used[freeNumber] do
						freeNumber = freeNumber + 1
					end
					symbol = freeNumber
				end
				nextAssignments[id] = symbol
				used[symbol] = true
			end
			workspace.symbol = nextAssignments[id]
		end
		assignments = nextAssignments
		promote = {}

		if path then
			local document = noctalia.json.encode({
				version = 3,
				shape_count = #shapes,
				session = session,
				assignments = assignments,
			})
			pendingSave = document ~= lastSaved and document or nil
			store.save()
		end
	end

	return store
end

return M
