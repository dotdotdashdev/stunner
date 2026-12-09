struct Particle {
  positionAge: vec4f,
  velocityLife: vec4f,
}

struct InstanceCustom {
  tint: vec4f,
  extras: vec4f,
  materialAndPadding: vec4f,
}

struct Step {
  dt: f32,
  count: u32,
  index: u32,
  padding: u32,
}

@group(0) @binding(0) var<storage, read_write> particles: array<Particle>;
@group(0) @binding(1) var<storage, read_write> matrices: array<mat4x4f>;
@group(0) @binding(2) var<storage, read_write> custom: array<InstanceCustom>;
@group(0) @binding(3) var<uniform> step: Step;

const GRAVITY = 5.5;
const EMITTER = vec3f(0.0, 0.12, 0.0);

fn random(seed: u32) -> f32 {
  var h = seed * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  h = (h >> 22u) ^ h;
  return f32(h & 0x00ffffffu) / 16777216.0;
}

fn spawn(id: u32, generation: u32, stagger: bool) -> Particle {
  let seed = id * 17u + generation * 1013u;
  let angle = random(seed) * 6.2831853;
  let speed = mix(0.35, 2.45, random(seed + 1u));
  let lift = mix(3.8, 7.4, random(seed + 2u));
  let launch = vec3f(cos(angle) * speed, lift, sin(angle) * speed);
  let life = 2.0 * lift / GRAVITY;
  let age = select(0.0, random(seed + 3u) * life, stagger);
  let position = EMITTER + launch * age - vec3f(0.0, 0.5 * GRAVITY * age * age, 0.0);
  let velocity = launch - vec3f(0.0, GRAVITY * age, 0.0);
  return Particle(vec4f(position, age), vec4f(velocity, life));
}

@compute @workgroup_size(128)
fn main(@builtin(global_invocation_id) invocation: vec3u) {
  let id = invocation.x;
  if (id >= step.count) {
    return;
  }

  // No invocation reads a different particle's state, so this buffer can be updated in place.
  var particle = particles[id];
  let age = particle.positionAge.w + step.dt;
  if (particle.velocityLife.w == 0.0) {
    particle = spawn(id, 0u, true);
  } else if (age >= particle.velocityLife.w) {
    particle = spawn(id, step.index, false);
  } else {
    let acceleration = vec3f(0.0, -GRAVITY, 0.0);
    let velocity = particle.velocityLife.xyz;
    let position = particle.positionAge.xyz + velocity * step.dt
      + 0.5 * acceleration * step.dt * step.dt;
    particle.positionAge = vec4f(position, age);
    particle.velocityLife = vec4f(velocity + acceleration * step.dt, particle.velocityLife.w);
  }
  particles[id] = particle;

  let scale = mix(0.045, 0.085, random(id * 3u + 7u));
  matrices[id] = mat4x4f(
    vec4f(scale, 0.0, 0.0, 0.0),
    vec4f(0.0, scale, 0.0, 0.0),
    vec4f(0.0, 0.0, scale, 0.0),
    vec4f(particle.positionAge.xyz, 1.0),
  );
  let tint = mix(vec3f(0.04, 0.41, 0.86), vec3f(0.32, 0.93, 0.83), random(id * 3u + 9u));
  custom[id] = InstanceCustom(vec4f(tint, 1.0), vec4f(0.0, 0.0, 0.0, 1.0), vec4f(0.0));
}
