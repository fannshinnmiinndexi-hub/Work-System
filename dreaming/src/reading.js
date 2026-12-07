import DOMPurify from 'dompurify';
import { renderMarkdown } from '../../work/src/md.js';

export const md = text => DOMPurify.sanitize(renderMarkdown(String(text || '')));
