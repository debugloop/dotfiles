local model = require("./model.luau")
local runtime = require("./runtime.luau")
local symbols = require("./symbols.luau").new()
local workspaces = {}
local pending = {}

noctalia.setUpdateInterval(250)
noctalia.state.set("workspaces", workspaces)

local function receive(line)
	local event = noctalia.json.decode(line)
	if type(event) ~= "table" then
		return
	end
	local changed
	workspaces, changed = model.apply(workspaces, event)
	if event.Disconnected or event.WorkspacesChanged then
		pending = {}
	end
	if event.WorkspacesChanged then
		symbols.assign(workspaces)
	end
	if changed then
		noctalia.state.set("workspaces", workspaces)
	end
end

local stream = string.format(
	"while true; do %s msg --json event-stream; printf '%%s\\n' '{\"Disconnected\":true}'; %s 1; done",
	runtime.niri,
	runtime.sleep
)
if not noctalia.runStream(stream, receive) then
	noctalia.log("Cannot start the Niri workspace stream")
end

function update()
	symbols.save()
	for _, workspace in ipairs(model.cleanupCandidates(workspaces)) do
		local id = workspace.id
		if not pending[id] then
			pending[id] = true
			local request = noctalia.json.encode(model.action("UnsetWorkspaceName", id))
			local started = noctalia.runAsync({ runtime.action, request }, function(result)
				if result.exitCode ~= 0 then
					pending[id] = nil
					noctalia.log("Cannot remove the empty workspace name: " .. result.stderr)
				end
			end)
			if not started then
				pending[id] = nil
			end
		end
	end
end
