shader_type spatial;
render_mode cull_back, depth_draw_opaque, diffuse_burley, specular_schlick_ggx;

uniform vec4 palette[18];
uniform float rim_strength : hint_range(0.0, 1.0) = 0.22;
uniform vec3 rim_color : source_color = vec3(0.95, 0.95, 0.96);

void fragment() {
	int id = clamp(int(COLOR.r * 31.0 + 0.5), 0, 17);
	vec4 c = palette[id];
	float ao = clamp(COLOR.g, 0.55, 1.0);
	ALBEDO = c.rgb * ao;
	METALLIC = clamp(UV2.x, 0.0, 1.0);
	ROUGHNESS = clamp(UV2.y, 0.08, 0.96);
	SPECULAR = 0.52;
	float ndotv = max(dot(NORMAL, VIEW), 0.0);
	float fresnel = pow(1.0 - ndotv, 3.2);
	ALBEDO += rim_color * (fresnel * rim_strength * mix(0.25, 1.0, METALLIC));
	EMISSION = c.rgb * c.a;
}
