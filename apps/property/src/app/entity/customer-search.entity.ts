import {Entity,Column,Index,PrimaryGeneratedColumn} from 'typeorm';

@Index(['customerId', 'createdAt'])
@Index(['deviceId', 'createdAt'])
@Entity()
export class CustomerSearchEntity{
  @PrimaryGeneratedColumn()
  id!:string;

  @Column({default:''})
  customerId!:string;

  @Column({type:'text',nullable:true})
  deviceId!:string | null;

  @Column({default:''})
  query!:string;

  @Column({default:''})
  location!:string;

  @Column({default:0})
  radius!:number;

  @Column({default:''})
  propertyType!:string;

  @Column({default:'rent'})
  listingKind!:string;

  @Column({default:false})
  hasVideoTour!:boolean;

  @Column({default:''})
  filtersJson!:string;

  @Column({default:''})
  resultPropertyIdsJson!:string;

  @Column({default:0})
  resultCount!:number;

  @Column({default:0})
  minPrice!:number;

  @Column({default:0})
  maxPrice!:number;

  @Column({default:''})
  subCounty!:string;

  @Column({default:''})
  district!:string;

  @Column({default: new Date()})
  createdAt!:Date;
}
