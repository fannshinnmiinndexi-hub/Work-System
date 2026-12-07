import nspell from 'nspell';
import aff from '../../../node_modules/dictionary-en/index.aff?raw';
import dic from '../../../node_modules/dictionary-en/index.dic?raw';

const dictionary = nspell(aff, dic);
export const misspelled = word => !dictionary.correct(word.replaceAll('’', "'"));
