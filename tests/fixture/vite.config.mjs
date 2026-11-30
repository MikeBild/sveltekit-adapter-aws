import { sveltekit } from '@sveltejs/kit/vite';
import { adapter } from 'sveltekit-adapter-aws';
export default { plugins: [sveltekit({ adapter: adapter() })] };
