import { isUint, type ProfileBody } from "./body.js";

export type ProfileContent = Omit<ProfileBody, "updatedAt">;
export type ProfileRevision = { rev: number; body: ProfileBody };

// Project known content in fixed order (including link keys) so object key
// order and explicit undefined optional fields do not change the revision time.
function content(body: ProfileContent): ProfileContent {
  const { displayName, bio, color, links, imageCid, emoji } = body;
  return {
    displayName,
    ...(bio === undefined ? {} : { bio }),
    ...(color === undefined ? {} : { color }),
    ...(links === undefined ? {} : { links: links.map(({ url, label }) => label === undefined ? { url } : { url, label }) }),
    ...(imageCid === undefined ? {} : { imageCid }),
    ...(emoji === undefined ? {} : { emoji }),
  };
}

/** Creates the next complete snapshot from valid content and the current winning revision. */
export function nextProfileRevision(
  previous: ProfileRevision | undefined, body: ProfileContent & { updatedAt?: number }, now: number,
): ProfileRevision {
  const fields = content(body);
  const changed = !previous || JSON.stringify(content(previous.body)) !== JSON.stringify(fields);
  const rev = previous ? previous.rev + 1 : 1;
  const updatedAt = !previous ? now : changed ? Math.max(now, previous.body.updatedAt + 1) : previous.body.updatedAt;
  if (!isUint(rev) || rev < 1 || !isUint(updatedAt)) throw new RangeError("Profile revision or timestamp out of range");
  return { rev, body: { ...fields, updatedAt } };
}
