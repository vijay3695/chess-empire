shader_type spatial;
render_mode cull_back, depth_draw_opaque, diffuse_burley, specular_schlick_ggx;

uniform sampler2D albedo_tex : source_color, filter_linear_mipmap, repeat_enable;
uniform sampler2D normal_tex : hint_normal, filter_linear_mipmap, repeat_enable;
uniform sampler2D roughness_tex : hint_roughness_r, filter_linear_mipmap, repeat_enable;

uniform vec4 albedo_tint : source_color = vec4(1.0, 0.94, 0.80, 1.0);
uniform vec4 patina_color : source_color = vec4(0.16, 0.12, 0.08, 1.0);
uniform vec4 rim_color : source_color = vec4(1.0, 0.88, 0.58, 1.0);

uniform float triplanar_scale : hint_range(0.5, 16.0) = 2.8;
uniform float normal_strength : hint_range(0.0, 2.0) = 0.85;
uniform float metallic_base : hint_range(0.0, 1.0) = 0.86;
uniform float roughness_base : hint_range(0.05, 1.0) = 0.34;
uniform float roughness_contrast : hint_range(0.0, 0.6) = 0.24;
uniform float patina_strength : hint_range(0.0, 0.7) = 0.26;
uniform float rim_strength : hint_range(0.0, 0.6) = 0.18;
uniform float rim_power : hint_range(1.5, 6.0) = 3.2;
uniform float base_emission_strength : hint_range(0.0, 0.5) = 0.0;

varying vec3 local_pos;
varying vec3 local_nrm;

void vertex() {
	local_pos = VERTEX;
	local_nrm = NORMAL;
}

void fragment() {
	vec3 obj_n = normalize(local_nrm);
	vec3 blend = pow(abs(obj_n), vec3(4.0));
	blend /= max(blend.x + blend.y + blend.z, 0.0001);

	vec2 uv_xy = local_pos.xy * triplanar_scale;
	vec2 uv_zy = local_pos.zy * triplanar_scale;
	vec2 uv_xz = local_pos.xz * triplanar_scale;

	vec3 alb_xy = texture(albedo_tex, uv_xy).rgb;
	vec3 alb_zy = texture(albedo_tex, uv_zy).rgb;
	vec3 alb_xz = texture(albedo_tex, uv_xz).rgb;
	vec3 tex_alb = alb_xy * blend.z + alb_zy * blend.x + alb_xz * blend.y;

	float r_xy = texture(roughness_tex, uv_xy).r;
	float r_zy = texture(roughness_tex, uv_zy).r;
	float r_xz = texture(roughness_tex, uv_xz).r;
	float tex_r = r_xy * blend.z + r_zy * blend.x + r_xz * blend.y;

	// Object-space triplanar normal perturbation (works cleanly even on UV-less meshes)
	vec3 n_xy = texture(normal_tex, uv_xy).xyz * 2.0 - 1.0;
	vec3 n_zy = texture(normal_tex, uv_zy).xyz * 2.0 - 1.0;
	vec3 n_xz = texture(normal_tex, uv_xz).xyz * 2.0 - 1.0;

	float sx = obj_n.x >= 0.0 ? 1.0 : -1.0;
	float sy = obj_n.y >= 0.0 ? 1.0 : -1.0;
	float sz = obj_n.z >= 0.0 ? 1.0 : -1.0;

	vec3 pert_xy = vec3(n_xy.x * normal_strength, n_xy.y * normal_strength, abs(obj_n.z) * sz);
	vec3 pert_zy = vec3(abs(obj_n.x) * sx, n_zy.y * normal_strength, n_zy.x * normal_strength);
	vec3 pert_xz = vec3(n_xz.x * normal_strength, abs(obj_n.y) * sy, n_xz.y * normal_strength);

	vec3 blended_obj_n = normalize(pert_xy * blend.z + pert_zy * blend.x + pert_xz * blend.y);
	vec3 view_n = normalize((VIEW_MATRIX * MODEL_MATRIX * vec4(blended_obj_n, 0.0)).xyz);
	NORMAL = view_n;

	// Cavity / chased-engraving patina: recessed dark grooves get warmer/darker patina & higher roughness
	float lum = dot(tex_alb, vec3(0.299, 0.587, 0.114));
	float raised = smoothstep(0.18, 0.68, lum);
	vec3 base_col = tex_alb * albedo_tint.rgb;
	vec3 final_alb = mix(mix(base_col, patina_color.rgb * base_col * 1.4, patina_strength), base_col, raised);

	// Crisp metallic Fresnel rim sheen so dark obsidian/bronze & gold edges catch battlefield light
	float ndotv = max(dot(view_n, VIEW), 0.0);
	float fresnel = pow(1.0 - ndotv, rim_power);
	float sheen_mask = mix(0.45, 1.0, raised);

	ALBEDO = final_alb + rim_color.rgb * (fresnel * rim_strength * 0.55 * sheen_mask);
	METALLIC = clamp(metallic_base * mix(0.72, 1.04, raised), 0.0, 1.0);
	ROUGHNESS = clamp(roughness_base + (tex_r - 0.5) * roughness_contrast + (1.0 - raised) * 0.14, 0.12, 0.88);
	SPECULAR = 0.62;
	EMISSION = rim_color.rgb * (fresnel * rim_strength * 0.24 * sheen_mask) + final_alb * base_emission_strength;
}
