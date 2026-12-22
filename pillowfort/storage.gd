extends Node
## Persistent per-player JSON storage (synced into games by Pillowfort).
##
## Registered as the `PillowfortStorage` autoload singleton. Survives reloads,
## browser restarts, and game updates. Direct `user://` files live in memory
## only in the sandboxed web player and reset on reload.
## Limits: <= 64 KB JSON per key, up to 64 keys, <= 256 KB total per player.
##
## Every async method returns a Dictionary:
##   `{ "ok": true, "data": <Variant>, "error": "" }` on success, or
##   `{ "ok": false, "data": null, "error": "<message>" }` on failure.
## Outside the browser (such as headless checks), calls safely fall back to
## defaults without crashing.

const _BRIDGE_GLOBAL := "pillowfortGodotBridge"

var _bridge: JavaScriptObject
var _bridge_checked := false
var _next_request_id := 1
var _pending_callbacks: Dictionary = {}
var _auto_save_callbacks: Dictionary = {}


class _PendingRequest extends RefCounted:
	signal completed(result: Dictionary)
	var done := false
	var result: Dictionary = {}

	func resolve(res: Dictionary) -> void:
		if done:
			return
		done = true
		result = res
		completed.emit(res)


func _exit_tree() -> void:
	var bridge := _get_bridge()
	if bridge != null:
		for sub_id in _auto_save_callbacks.keys():
			bridge.storageUnsubscribeAutoSave(sub_id)
	_auto_save_callbacks.clear()
	_pending_callbacks.clear()


## Reads stored JSON for `key`, returning `default_value` in `data` when unset
## (or outside the browser).
func get_value(key: String, default_value: Variant = null) -> Dictionary:
	var bridge := _get_bridge()
	if bridge == null:
		return {"ok": true, "data": default_value, "error": ""}
	return await _call_bridge("get", {"key": key, "defaultValue": default_value})


## Saves JSON-serializable `value` under `key` to host cache + cloud.
func set_value(key: String, value: Variant) -> Dictionary:
	var bridge := _get_bridge()
	if bridge == null:
		return {"ok": true, "data": value, "error": ""}
	return await _call_bridge("set", {"key": key, "value": value})


## Deletes a single stored key.
func delete_key(key: String) -> Dictionary:
	var bridge := _get_bridge()
	if bridge == null:
		return {"ok": true, "data": null, "error": ""}
	return await _call_bridge("delete", {"key": key})


## Clears all stored keys for this player and game.
func clear() -> Dictionary:
	var bridge := _get_bridge()
	if bridge == null:
		return {"ok": true, "data": null, "error": ""}
	return await _call_bridge("clear", {})


## Lists stored keys (`data` is an Array of String).
func keys() -> Dictionary:
	var bridge := _get_bridge()
	if bridge == null:
		return {"ok": true, "data": [], "error": ""}
	return await _call_bridge("keys", {})


## Runs `callback(reason: String)` synchronously on tab hide/close, host flush,
## and every `intervalMs` (default 10000, min 1000; 0 disables timer).
## Return a Dictionary of `{ key: value }` entries (or a single value when
## `options["key"]` is set), or `null` to skip saving. Must not `await`.
## Returns a `Callable` that unsubscribes the listener.
func on_auto_save(callback: Callable, options: Dictionary = {}) -> Callable:
	if not callback.is_valid():
		return func() -> void: pass
	var bridge := _get_bridge()
	if bridge == null:
		return func() -> void: pass
	var js_cb := JavaScriptBridge.create_callback(func(js_args: Array) -> void:
		if not callback.is_valid():
			return
		var raw_reason: Variant = js_args[0] if js_args.size() > 0 else null
		var reason := str(raw_reason) if raw_reason != null else ""
		var payload: Variant = callback.call(reason)
		if payload == null:
			return
		var json := JSON.stringify(payload)
		if js_args.size() > 1 and js_args[1] != null:
			js_args[1].submit(json)
	)
	var sub_id := int(bridge.storageSubscribeAutoSave(JSON.stringify(options), js_cb))
	if sub_id == 0:
		return func() -> void: pass
	_auto_save_callbacks[sub_id] = js_cb
	return func() -> void:
		if not _auto_save_callbacks.has(sub_id):
			return
		_auto_save_callbacks.erase(sub_id)
		var current_bridge := _get_bridge()
		if current_bridge != null:
			current_bridge.storageUnsubscribeAutoSave(sub_id)


func _get_bridge() -> JavaScriptObject:
	if _bridge_checked:
		return _bridge
	_bridge_checked = true
	if OS.has_feature("web"):
		_bridge = JavaScriptBridge.get_interface(_BRIDGE_GLOBAL)
	return _bridge


func _call_bridge(method: String, args: Dictionary) -> Dictionary:
	var bridge := _get_bridge()
	if bridge == null:
		return {"ok": false, "data": null, "error": "Storage bridge unavailable"}
	var req := _PendingRequest.new()
	var req_id := _next_request_id
	_next_request_id += 1
	var cb := JavaScriptBridge.create_callback(func(js_args: Array) -> void:
		_pending_callbacks.erase(req_id)
		var raw_arg: Variant = js_args[0] if js_args.size() > 0 else null
		var raw := str(raw_arg) if raw_arg != null else ""
		req.resolve(_parse_result(raw))
	)
	_pending_callbacks[req_id] = cb
	bridge.storageCall(method, JSON.stringify(args), cb)
	if not req.done:
		await req.completed
	return req.result


func _parse_result(raw: String) -> Dictionary:
	var parsed: Variant = JSON.parse_string(raw) if not raw.is_empty() else null
	if parsed is Dictionary:
		return {
			"ok": bool(parsed.get("ok", false)),
			"data": parsed.get("data", null),
			"error": str(parsed.get("error", "")),
		}
	return {"ok": false, "data": null, "error": "Malformed storage bridge response"}
