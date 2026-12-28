// A programme's dialog: the guide's pop-up opened out ("More…", right where the pop-up was), or in the middle of the
// screen when it is opened another way (the keyboard's "i", Search). And the place where whichever dialog is open
// gets drawn.
//
// What can be done with a programme and its channel is in useProgramme.ts; how it looks is in ProgrammeCard.tsx, and
// with a controller in ProgrammeSheet.tsx.

import { useEffect, useRef } from 'react'
import { useStore } from '../../lib/store'
import { closeDialog, useNav } from '../../app/nav'
import { useCouch } from '../../input/couch'
import { RemoteDialog } from '../../ui/Remote'
import { MyGroupsDialog, PutInGroupsDialog } from '../groups/MyGroups'
import { ArrangeDialog } from '../groups/Arrange'
import { ByTimeDialog } from '../recordings/ByTime'
import { GuideMatchDialog } from './GuideMatchDialog'
import { ProgrammeCard, usePlace } from './ProgrammeCard'
import { ProgrammeMenu } from './ProgrammeMenu'
import { ProgrammeSheet } from './ProgrammeSheet'
import { programmeStore } from './store'

function ProgrammeDialog () {
  const couch = useCouch()
  const { ch, block, lineup, favIds, at, over } = useStore(programmeStore, (s) => s)
  if (!ch) return null
  const about = { ch, block, lineup, favIds }
  return couch ? <ProgrammeSheet {...about} over={over} /> : <WholeCard {...about} at={at} />
}

function WholeCard ({ at, ...about }: {
  at?: { left: number, top: number }
} & Omit<Parameters<typeof ProgrammeCard>[0], 'onMore' | 'onDone'>) {
  const { ref, place } = usePlace((width, height) => at ?? {
    left: (window.innerWidth - width) / 2,
    top: (window.innerHeight - height) / 2,
  })
  // On the first thing to do, so the arrows start there (once it is placed: what is hidden can't have the focus)
  const placed = !!place
  useEffect(() => {
    if (placed) ref.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true })
  }, [ref, placed])
  // The second half of a double click on "More…" is not meant for whatever is now under the pointer
  const opened = useRef(Date.now())
  return (
    <div
      className={'dialog-backdrop' + (at ? ' card-back' : '')}
      onClickCapture={(e) => { if (at && e.detail > 1 && Date.now() - opened.current < 500) e.stopPropagation() }}
      onClick={(e) => { if (e.target === e.currentTarget) closeDialog() }}
      onContextMenu={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); closeDialog() } }}
    >
      <div
        ref={ref}
        className="pmenu whole"
        style={place ?? { visibility: 'hidden' }}
        role="dialog"
        aria-modal={at ? undefined : true}
        aria-label={about.block?.p?.title ?? about.ch.name}
        data-nav-scope
      >
        <ProgrammeCard {...about} onDone={closeDialog} />
      </div>
    </div>
  )
}

/** Renders whichever of these dialogs is open (mounted once in App). */
export function GlobalDialogs () {
  const dialog = useNav((s) => s.dialog)
  return (
    <>
      <ProgrammeMenu />
      {dialog?.kind === 'programme' && <ProgrammeDialog />}
      {dialog?.kind === 'guideMatch' && <GuideMatchDialog />}
      {dialog?.kind === 'byTime' && <ByTimeDialog channel={dialog.channel} />}
      {dialog?.kind === 'remote' && <RemoteDialog />}
      {dialog?.kind === 'myGroups' && <MyGroupsDialog key={dialog.edit} of={dialog.of} edit={dialog.edit} />}
      {dialog?.kind === 'arrange' && <ArrangeDialog list={dialog.list} name={dialog.name} />}
      {dialog?.kind === 'putInGroups' && <PutInGroupsDialog of={dialog.of} ids={dialog.ids} name={dialog.name} />}
    </>
  )
}
