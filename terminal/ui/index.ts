/**
 * The terminal's kit: the parts every screen is built from, in the approved design's look
 * (docs/terminal/design/2026-11-16/). A screen takes its parts from here and writes no colour, face or size of its own.
 */
export { Panel, PanelFoot, type PanelTone } from './Panel';
export { Page, PageHead, ActionBody, PanelRow, type PageKind } from './Page';
export { Action, Quiet, QuietLink } from './buttons';
export { Title, Kick, Figure } from './Type';
export { Tabs, Segment, type TabItem, type SegmentItem } from './Tabs';
export { Table, TableHead, TableRow, Cell, CoinCell, ListRow, type FoldStep } from './Table';
export { Tile } from './Tile';
export { AmountField, Shares, amountText } from './AmountField';
export { Switch, SwitchRow, Slider, Chip, Select } from './controls';
export { Columns, useColumnSet } from './Columns';
export { type ColumnSet } from './column-set';
export { SayLine } from './SayLine';
export { Info } from './Info';
export { SourceCredit, COINGECKO_CREDIT_HREF } from './SourceCredit';
export { PrivateSwitch, usePrivateMode, privateModeOpen, usePrivateHere, usePrivatePartHere, usePrivateRoot } from './PrivacyToggle';
export { PrivacyBand, PrivacyCount, PrivacyInfo, PrivacyKeysLine, usePrivacyCount, readPrivacyCount, type CountState } from './PrivacyBand';
export { PRIVATE_BOOT_SCRIPT, modeShown, privatePath, turned, type ModeShown, type PrivateMode } from './private-mode';
export { Search } from './Search';
export { NoteField, Picks } from './NoteField';
export { TextField } from './TextField';
export { CoinLogo, coinIcon } from './CoinLogo';
export { priceText, usdText, sumText, changeText, changeTone, amountOf, foldZeros, stepFigure } from './figures';
export { Icon, type IconName } from './icons';
export {
  Desk,
  DeskReset,
  SplitDesk,
  DESK_BOOT_SCRIPT,
  DESK_UI,
  SPLIT_FOLDABLE,
  TRADING_FOLDABLE,
  deskKey,
  deskResetVar,
  deskStyles,
  getDeskMemory,
  hydrateDesk,
  resetDesk,
  setDeskFolded,
  setDeskMeasure,
  useDeskCustom,
  useDeskMemory,
  type DeskFoldable,
  type DeskLimits,
  type DeskMemory,
  type DeskPart,
  type DeskSpec,
  type TicketSlot,
} from './desk';
export { cx } from './cx';
export { scaleOf } from './scale';
