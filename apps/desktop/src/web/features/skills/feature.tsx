import React from 'react'
import { ArrowLeft, Hammer, Plug } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { SKILL_SURFACE_SETTINGS } from '../../../common/contracts/skills'
import { getSkills, setSkillActive } from '../../api'
import { skillsWorkbenchTools } from './tools'
import type { FeatureModule } from '../../contracts/features'
import { Skills } from '../../components/business/Skills'
import { Button, Page, PageBody, Tabs, TabsList, TabsTrigger } from '../../components/ui'
import { useApp } from '../../store'
import { Connectors } from './Connectors'

const NAVIGATION_TRIGGER_CLASS =
  '!h-[var(--control-height-md)] !gap-[calc(var(--space-3)/2)] !pl-[var(--space-2)] !pr-[var(--space-3)] !py-[calc(var(--space-3)/2)] !rounded-[var(--radius-4)] [font-family:var(--font-serif)] !text-[length:var(--font-subhead)] !font-[var(--fw-medium)] !leading-[var(--space-5)] data-[state=active]:!bg-[var(--brand-light-bg-default)] data-[state=active]:!text-[var(--brand-text-primary)] data-[state=active]:!shadow-none'

function SkillCenter(): React.JSX.Element {
  const { t } = useTranslation('skills')
  const { t: components } = useTranslation('components')
  const { state, act } = useApp()
  const returnProject = state.projects.find(
    (project) => project.id === state.workbenchReturnProjectId
  )
  const [section, setSection] = React.useState('skills')
  const target = state.skillCenterTarget
  React.useLayoutEffect(() => {
    if (target) setSection(target.section ?? 'skills')
  }, [target])
  const navigation = (
    <Tabs value={section} onValueChange={(value) => setSection(String(value))}>
      <TabsList
        aria-label={t('connectors.navigation')}
        className="!h-[var(--control-height-md)] !justify-start !gap-[var(--space-2)] !bg-transparent !p-0 [&>span]:hidden"
      >
        <TabsTrigger value="skills" className={NAVIGATION_TRIGGER_CLASS}>
          <Hammer aria-hidden="true" className="size-[var(--icon-8)]" />
          {t('connectors.skills')}
        </TabsTrigger>
        <TabsTrigger value="connectors" className={NAVIGATION_TRIGGER_CLASS}>
          <Plug aria-hidden="true" className="size-[var(--icon-8)]" />
          {t('connectors.title')}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  )
  return (
    <Page
      padding="none"
      className={`h-full overflow-hidden [[data-theme=dark]_&]:bg-[var(--bg-page)] pt-[var(--space-6)] pb-[var(--space-4)] ${section === 'skills' ? '[--catalog-inset:var(--space-6)]' : 'px-[var(--space-6)]'}`}
      data-testid="skill-center"
    >
      {returnProject && (
        <Button
          variant="ghost"
          className={`mb-[var(--space-3)] w-fit ${section === 'skills' ? 'mx-[var(--space-6)]' : ''}`}
          data-testid="skills-return-conversation"
          icon={<ArrowLeft aria-hidden="true" />}
          onClick={() => {
            act.selectProject(returnProject.id)
            act.openWorkbenchView('resource', { preserveProject: true })
          }}
        >
          {components('composer.returnSkillConversation')}
        </Button>
      )}
      <PageBody className="min-h-0 flex-1 grid-rows-[minmax(0,1fr)]">
        {section === 'skills' ? (
          <Skills
            navigation={navigation}
            target={target}
            detailContentClassName="!left-[calc(50%+var(--layout-rail-width)/2)] [--skills-document-viewport-width:min(var(--skills-document-width),calc(100vw-var(--layout-rail-width)-var(--space-8)))]"
          />
        ) : (
          <Connectors navigation={navigation} />
        )}
      </PageBody>
    </Page>
  )
}

export function skillsFeature(): FeatureModule {
  return {
    id: 'skills',
    workbenchTools: skillsWorkbenchTools({
      get: async (name) =>
        (await getSkills(SKILL_SURFACE_SETTINGS)).find((skill) => skill.name === name),
      save: setSkillActive,
    }),
    activityItems: [
      {
        key: 'skills',
        label: (i18n) => i18n.getFixedT(null, 'layout')('extensions'),
        icon: 'sparkle',
        order: 40,
      },
    ],
    panels: [
      {
        key: 'skills',
        title: (i18n) => i18n.getFixedT(null, 'layout')('extensions'),
        slot: 'page',
        render: () => <SkillCenter />,
      },
    ],
  }
}
