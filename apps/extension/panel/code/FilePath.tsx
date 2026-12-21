import { Fragment } from 'react';
import { visible } from '../../src/text/visible';

/**
 * A path in full, however long it is. Each folder keeps to itself, because a name in a language that is written from the
 * right would otherwise change the order in which the folders seem to come.
 */
export function FilePath({ path }: { readonly path: string }) {
  return (
    <code className="file-path" dir="ltr">
      {path.split('/').map((name, index) => (
        <Fragment key={index}>
          {index > 0 && '/'}
          <bdi>{visible(name)}</bdi>
        </Fragment>
      ))}
    </code>
  );
}
