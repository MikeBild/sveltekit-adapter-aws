import { read } from '$app/server';
import asset from './sample.txt?url&no-inline';

export const GET = () => read(asset);
