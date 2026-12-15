local model = require("./model.luau")
local runtime = require("./runtime.luau")
local icons = assert(noctalia.json.decode(assert(noctalia.readFile("icons.json"))))
local workspaces = noctalia.state.get("workspaces") or {}
local hovered
local output = barWidget.outputName()
local vertical = barWidget.isVertical()
local lastView

local function action(name, id)
	noctalia.runAsync({ runtime.action, noctalia.json.encode(model.action(name, id)) })
end

local render
render = function()
	-- Noctalia 5.4 state-watch callbacks have no bar snapshot.
	local currentOutput = barWidget.outputName()
	if currentOutput ~= nil then
		output = currentOutput
		vertical = barWidget.isVertical()
	end
	local items = model.items(workspaces, output, icons, hovered, {
		focused_color = noctalia.getConfig("focused_color"),
		occupied_color = noctalia.getConfig("occupied_color"),
		empty_color = noctalia.getConfig("empty_color"),
		urgent_color = noctalia.getConfig("urgent_color"),
	})
	local view = noctalia.json.encode({ output = output, vertical = vertical, items = items })
	if view == lastView then
		return
	end
	lastView = view
	local children = {}
	for _, item in ipairs(items) do
		local content = {}
		local size = math.min(item.fontSize, item.fontSize * 18 / (14 * #item.glyphs))
		for index, name in ipairs(item.glyphs) do
			table.insert(
				content,
				ui.glyph({
					key = "symbol-" .. tostring(index),
					name = name,
					size = size,
					color = item.color,
					opacity = item.opacity,
				})
			)
		end
		table.insert(
			children,
			ui.row({
				key = tostring(item.id),
				fill = item.fill,
				radius = 0,
				width = 24,
				height = 24,
				padding = 0,
				gap = 0,
				align = "center",
				justify = "center",
				onClick = function()
					action("FocusWorkspace", item.id)
				end,
				onHover = "onWorkspaceHover",
			}, content)
		)
	end
	local container = vertical and ui.column or ui.row
	barWidget.render(container({
		key = "workspaces",
		gap = 4,
		align = "center",
		padding = 0,
	}, children))
end

noctalia.state.watch("workspaces", function(value)
	workspaces = value or {}
	render()
end)

function update()
	render()
end

function onWorkspaceHover(state, key)
	local id = tonumber(key)
	local nextHovered = hovered
	if state == "true" then
		nextHovered = id
	elseif hovered == id then
		nextHovered = nil
	end
	if hovered ~= nextHovered then
		hovered = nextHovered
		render()
	end
end

function onScroll(axis, steps)
	if axis ~= "vertical" or steps == 0 then
		return
	end
	local name = steps < 0 and "FocusWorkspaceUp" or "FocusWorkspaceDown"
	for _ = 1, math.abs(steps) do
		action(name)
	end
end

render()
