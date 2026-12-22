extends Node
## Touch gamepad overlay for phones (synced into games by Pillowfort).
##
## Registered as the `PillowfortGamepad` autoload singleton. Shown only on touch
## devices; don't build custom on-screen buttons or touch zones.
##
## `controls` Dictionary keys (all optional):
##   - `dpad`: `true`, `"arrows"`, or `"wasd"` (Arrow keys by default, or WASD)
##   - `a`: `true`, label String (<= 8 chars), or `{ "label": String, "key": String }` (default `"Space"`)
##   - `b`: `true`, label String, or `{ "label": String, "key": String }` (default `"Shift"`)
##   - `x`: `true`, label String, or `{ "label": String, "key": String }` (default `"X"`; enables diamond)
##   - `y`: `true`, label String, or `{ "label": String, "key": String }` (default `"Y"`; enables diamond)
##   - `zoom`: `true` (two-finger pinch sends mouse wheel events)
## Optional `on_look`: `Callable(dx: float, dy: float)` for drag camera look
## deltas in pixels. Games that capture the mouse (`Input.MOUSE_MODE_CAPTURED`)
## also receive virtual pointer-lock mouse motion automatically on touch.
##
## Control touches are consumed by the overlay and fire standard keyboard events
## on the game canvas so Godot's `InputMap` receives them directly.
## Keep HUD out of the bottom-left and bottom-right corners.

const _BRIDGE_GLOBAL := "pillowfortGodotBridge"

var _bridge: JavaScriptObject
var _bridge_checked := false
var _look_callback: JavaScriptObject


func _exit_tree() -> void:
	clear_controls()


## Shows or updates touch controls on phones (safe to call per scene or frame).
## Pass an empty Dictionary (or call `clear_controls()`) to hide controls on
## menus, cutscenes, or game-over screens.
func set_controls(controls: Dictionary = {}, on_look: Callable = Callable()) -> void:
	if controls.is_empty() and not on_look.is_valid():
		clear_controls()
		return
	var bridge := _get_bridge()
	if bridge == null:
		return
	if on_look.is_valid():
		_look_callback = JavaScriptBridge.create_callback(func(js_args: Array) -> void:
			if not on_look.is_valid():
				return
			var dx := float(js_args[0]) if js_args.size() > 0 else 0.0
			var dy := float(js_args[1]) if js_args.size() > 1 else 0.0
			on_look.call(dx, dy)
		)
		bridge.gamepadSetControls(JSON.stringify(controls), _look_callback)
	else:
		_look_callback = null
		bridge.gamepadSetControls(JSON.stringify(controls), null)


## Hides the touch gamepad (menus, cutscenes, game over).
func clear_controls() -> void:
	_look_callback = null
	var bridge := _get_bridge()
	if bridge != null:
		bridge.gamepadSetControls("null", null)


func _get_bridge() -> JavaScriptObject:
	if _bridge_checked:
		return _bridge
	_bridge_checked = true
	if OS.has_feature("web"):
		_bridge = JavaScriptBridge.get_interface(_BRIDGE_GLOBAL)
	return _bridge
