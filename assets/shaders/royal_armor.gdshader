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
	vec3 an = abs(obj_n);

	// Dominant-axis planar projection: 3 texture fetches instead of 9 (3x less WebGL2 bandwidth)
	vec2 uv_p;
	float axis_mode;
	if (an.z >= an.x && an.z >= an.y) {
		uv_p = local_pos.xy * triplanar_scale;
		axis_mode = 0.0;
	} else if (an.x >= an.y) {
		uv_p = local_pos.zy * triplanar_scale;
		axis_mode = 1.0;
	} else {
		uv_p = local_pos.xz * triplanar_scale;
		axis_mode = 2.0;
	}

	vec3 tex_alb = texture(albedo_tex, uv_p).rgb;
	float tex_r = texture(roughness_tex, uv_p).r;
	vec3 n_sample = texture(normal_tex, uv_p).xyz * 2.0 - 1.0;

	vec3 blended_obj_n;
	if (axis_mode < 0.5) {
		float sz = obj_n.z >= 0.0 ? 1.0 : -1.0;
		blended_obj_n = normalize(vec3(n_sample.x * normal_strength, n_sample.y * normal_strength, max(an.z, 0.2) * sz));
	} else if (axis_mode < 1.5) {
		float sx = obj_n.x >= 0.0 ? 1.0 : -1.0;
		blended_obj_n = normalize(vec3(max(an.x, 0.2) * sx, n_sample.y * normal_strength, n_sample.x * normal_strength));
	} else {
		float sy = obj_n.y >= 0.0 ? 1.0 : -1.0;
		blended_obj_n = normalize(vec3(n_sample.x * normal_strength, max(an.y, 0.2) * sy, n_sample.y * normal_strength));
	}
	vec3 view_n = normalize((VIEW_MATRIX * MODEL_MATRIX * vec4(blended_obj_n, 0.0)).xyz);
	NORMAL = view_n;

	// Cavity / chased-engraving patina: recessed dark grooves get warmer/darker patina & higher roughness
	float lum = dot(tex_alb, vec3(0.299, 0.587, 0.114));
	float raised = smoothstep(0.18, 0.68, lum);
	vec3 base_col = tex_alb * albedo_tint.rgb;
	vec3 final_alb = mix(mix(base_col, patina_color.rgb * base_col * 1.3, patina_strength), base_col, raised);

	// Crisp neutral Fresnel sheen so dark gunmetal/black armor edges catch daylight cleanly
	float ndotv = max(dot(view_n, VIEW), 0.0);
	float fresnel = pow(1.0 - ndotv, rim_power);
	float sheen_mask = mix(0.45, 1.0, raised);

	ALBEDO = final_alb + rim_color.rgb * (fresnel * rim_strength * 0.42 * sheen_mask);
	METALLIC = clamp(metallic_base * mix(0.72, 1.04, raised), 0.0, 1.0);
	ROUGHNESS = clamp(roughness_base + (tex_r - 0.5) * roughness_contrast + (1.0 - raised) * 0.14, 0.14, 0.88);
	SPECULAR = 0.56;
	EMISSION = rim_color.rgb * (fresnel * rim_strength * 0.10 * sheen_mask) + final_alb * base_emission_strength;
}
